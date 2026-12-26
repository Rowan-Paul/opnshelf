import { CONTENT_PRIVACY_THROTTLE_JOB } from "../privacy/content-privacy-throttle";
import { LIST_ADD_RETRY_JOB } from "../lists/list-add-retry-policy";
import { BingersSyncService } from "../bingers-sync/bingers-sync.service";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import {
	WatchMigrationPds,
	WatchMigrationPdsError,
} from "../privacy/watch-migration-pds";
import { requireWatchSession } from "../privacy/watch-operation";
import { WATCH_COLLECTIONS } from "../privacy/watch-record-migration";
import { PrivateSettingsService } from "../pds/private-settings.service";
import { Agent } from "@atproto/api";
import { Tap } from "@atproto/tap";
import {
	forwardRef,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from "@nestjs/common";
import type { Prisma } from "../generated/client";
import { BackendEnv } from "../config/env.schema";
import { $nsid as EPISODE_COLLECTION } from "../lexicons/xyz/opnshelf/episode";
import { $nsid as FOLLOW_COLLECTION } from "../lexicons/xyz/opnshelf/follow";
import { $nsid as LIBRARY_ITEM_COLLECTION } from "../lexicons/xyz/opnshelf/library/item";
import { $nsid as LIST_COLLECTION } from "../lexicons/xyz/opnshelf/list";
import { $nsid as LIST_ITEM_COLLECTION } from "../lexicons/xyz/opnshelf/list/item";
import { $nsid as MOVIE_COLLECTION } from "../lexicons/xyz/opnshelf/movie";
import { $nsid as NOTE_COLLECTION } from "../lexicons/xyz/opnshelf/note";
import { $nsid as PROFILE_COLLECTION } from "../lexicons/xyz/opnshelf/profile.defs";
import { $nsid as RATING_COLLECTION } from "../lexicons/xyz/opnshelf/rating";
import { $nsid as DOCUMENT_COLLECTION } from "../lexicons/site/standard/document";
import { $nsid as REVIEW_COLLECTION } from "../lexicons/xyz/opnshelf/review";
import { $nsid as REVIEW_LIKE_COLLECTION } from "../lexicons/xyz/opnshelf/review/like";
import { PrismaService } from "../prisma/prisma.service";
import { AUTH_SERVICE } from "../auth/auth.tokens";
import type { AuthService } from "../auth/auth.service";
import { TraktSyncService } from "../trakt-sync/trakt-sync.service";
import { PopfeedSyncService } from "../popfeed-sync/popfeed-sync.service";
import { syncBusy } from "../integrations/integration-error";
import { WatchAccountBusyError } from "../privacy/watch-account-lock";
import type { IntegrationProviderId } from "../integrations/providers";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { pdsRequestError } from "../common/pds-request-error";
import {
	ACCOUNT_DELETION_JOB_TYPE,
	buildAccountDeletionData,
	parseAccountDeletionData,
	type AccountDeletionJobData,
} from "./background-job-data";
import {
	MAX_EPOCH_MS,
	dbDateFromMs,
	dbDateFromNow,
	dbNow,
	nowMs,
} from "../common/time";

interface ATSession {
	did: string;
}

const RECORDS_PAGE_SIZE = 100;
const ACTIVE_DELETION_STATUSES = ["queued", "running", "waiting_retry"];
// A deletion job stuck in "running" longer than this was orphaned by a crash
// (single-instance worker — nothing else owns it). Reset it so it re-runs and
// the user is no longer blocked by createDeletionJob's Conflict guard.
const STALE_RUNNING_MS = 5 * 60 * 1000;
// Persist progress at most once per this many deleted records (instead of after
// every single record) to avoid thousands of DB writes in one run.
const PROGRESS_FLUSH_EVERY = 50;
// Delete at most this many records per worker tick, then yield so other jobs
// (privacy changes + other deletions) get a turn instead of being starved.
// It is also the most writes one com.atproto.repo.applyWrites may hold.
const DELETION_BATCH_SIZE = 200;
// A failed batch is retried in parts of this size, then record by record.
const DELETION_RETRY_SIZE = 20;
// Single deletes the PDS may refuse before the rest of the batch is given up.
const MAX_REFUSED_RECORDS = 20;
const MAX_CONSECUTIVE_RATE_LIMIT_RETRIES = 6;
const RATE_LIMIT_WAIT_MESSAGE =
	"Your data store is rate limiting deletion. We'll resume automatically.";

// Ordered PDS deletion steps. Resume picks up at the persisted currentStep and
// skips earlier steps entirely (their records are already gone — re-deleting is
// a no-op via isAtprotoRecordMissingError, but skipping avoids needless PDS calls).
const PDS_DELETION_STEPS = [
	"movies",
	"episodes",
	"library_items",
	"ratings",
	"follows",
	"notes",
	"reviews",
	"review_likes",
	"blog_mirrors",
	"list_items",
	"lists",
	"profile",
] as const;
type PdsDeletionStep = (typeof PDS_DELETION_STEPS)[number];
// Deleted in batches. Reviews are not: their blog mirrors are found through the
// local Review, so Reviews and mirrors keep going one record at a time.
const BATCHED_STEPS: ReadonlySet<PdsDeletionStep> = new Set([
	"movies",
	"episodes",
	"library_items",
	"ratings",
	"follows",
	"notes",
	"review_likes",
	"list_items",
	"lists",
]);

@Injectable()
export class UserDeletionService {
	private readonly logger = new Logger(UserDeletionService.name);
	private readonly tab: Tap;

	constructor(
		private readonly prisma: PrismaService,
		@Inject(AUTH_SERVICE)
		private readonly authService: Pick<AuthService, "restore" | "revoke">,
		config: BackendEnv,
		private readonly privateSettings: PrivateSettingsService,
		private readonly watchPrivacy: WatchPrivacyCoordinator,
		@Optional() private readonly traktSync?: TraktSyncService,
		@Optional() private readonly popfeedSync?: PopfeedSyncService,
		@Optional()
		@Inject(forwardRef(() => BingersSyncService))
		private readonly bingersSync?: BingersSyncService,
	) {
		this.tab = new Tap(config.TAB_URL || "http://localhost:2480", {
			adminPassword: config.TAB_ADMIN_PASSWORD,
		});
	}

	/** Stop every Integration first so no sync run starts during deletion. */
	private async disconnectIntegrations(did: string) {
		// Typed by provider id: a new Integration fails to compile until it is here.
		const services: Record<
			IntegrationProviderId,
			{ disconnectForDeletion(did: string): Promise<void> } | undefined
		> = {
			trakt: this.traktSync,
			popfeed: this.popfeedSync,
			bingers: this.bingersSync,
		};
		for (const service of Object.values(services))
			await service?.disconnectForDeletion(did);
	}

	/**
	 * A User-requested deletion waits for a running sync or Watch operation to
	 * release the account lock. If it is still held, report SYNC_BUSY so the
	 * client retries; nothing has been deleted at that point.
	 */
	private async waitForAccount<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if (error instanceof WatchAccountBusyError) throw syncBusy();
			throw error;
		}
	}

	private async requireNoActiveDeletion(
		db: Pick<Prisma.TransactionClient, "backgroundJob">,
		did: string,
	) {
		const existing = await db.backgroundJob.findFirst({
			where: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				userDid: did,
				status: { in: ACTIVE_DELETION_STATUSES },
			},
		});
		if (existing) {
			throw new ConflictException("An account deletion is already in progress");
		}
	}

	async deleteUserSync(did: string): Promise<void> {
		await this.requireNoActiveDeletion(this.prisma, did);
		await this.waitForAccount(() =>
			this.watchPrivacy.stopForAccountDeletion(did, { wait: true }),
		);
		const user = await this.prisma.user.findUnique({
			where: { did },
		});

		if (!user) {
			throw new NotFoundException("User not found");
		}

		await this.disconnectIntegrations(did);
		await this.waitForAccount(() =>
			this.deleteLocalAccount(did, { wait: true }),
		);
	}

	private async deleteLocalAccount(
		did: string,
		options?: {
			wait?: boolean;
			job?: { id: string; data: AccountDeletionJobData };
		},
	): Promise<void> {
		await this.watchPrivacy.deleteLocalAccount(
			did,
			async (tx) => {
				// Recheck under the same lock as async job creation. An active
				// job must retain the original local account until it terminates.
				if (!options?.job) await this.requireNoActiveDeletion(tx, did);
				// Revoke the OAuth session too: it lives in a standalone table (no FK
				// cascade), so deleting the user alone leaves a live session behind.
				// Revoke only once the account lock is held, so a busy lock leaves the
				// session valid for the client's retry.
				await this.authService.revoke(did);
				await tx.backgroundJob.deleteMany({
					where: {
						userDid: did,
						type: { in: [LIST_ADD_RETRY_JOB, CONTENT_PRIVACY_THROTTLE_JOB] },
					},
				});
				await tx.user.delete({ where: { did } });
				if (options?.job) {
					await tx.backgroundJob.update({
						where: { id: options.job.id },
						data: {
							status: "completed",
							completedAt: dbNow(),
							data: { ...options.job.data, currentStep: "completed" },
						},
					});
				}
			},
			options?.wait === undefined ? undefined : { wait: options.wait },
		);

		try {
			await this.tab.removeRepos([did]);
		} catch (error) {
			this.logger.warn(
				`Failed to stop tracking deleted user ${did} in Tab`,
				error instanceof Error ? error.stack : undefined,
			);
		}
	}

	async createDeletionJob(did: string, deletePdsData: boolean) {
		await this.disconnectIntegrations(did);
		return this.waitForAccount(() =>
			this.watchPrivacy.withAccountLock(
				did,
				() => this.createDeletionJobLocked(did, deletePdsData),
				{ wait: true, operationName: "account-deletion.createDeletionJob" },
			),
		);
	}
	private async createDeletionJobLocked(did: string, deletePdsData: boolean) {
		const user = await this.prisma.user.findUnique({
			where: { did },
		});

		if (!user) {
			throw new NotFoundException("User not found");
		}

		await this.requireNoActiveDeletion(this.prisma, did);

		const [
			movieCount,
			episodeCount,
			ratingCount,
			followCount,
			noteCount,
			reviewCount,
		] = await Promise.all([
			this.prisma.trackedMovie.count({ where: { userDid: did } }),
			this.prisma.trackedEpisode.count({ where: { userDid: did } }),
			this.prisma.rating.count({ where: { userDid: did } }),
			this.prisma.follow.count({
				where: { followerDid: did, rkey: { not: null } },
			}),
			this.prisma.note.count({ where: { userDid: did } }),
			this.prisma.review.count({ where: { userDid: did } }),
		]);

		// +1 for profile record, list items and lists are counted dynamically
		const totalRecords =
			movieCount +
			episodeCount +
			ratingCount +
			followCount +
			noteCount +
			reviewCount +
			1;

		return this.prisma.backgroundJob.create({
			data: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				userDid: did,
				status: "queued",
				data: buildAccountDeletionData({
					deletePdsData,
					totalRecords,
				}),
			},
		});
	}

	async getCurrentDeletionJob(userDid: string) {
		return this.prisma.backgroundJob.findFirst({
			where: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				userDid,
			},
			orderBy: [{ createdAt: "desc" }],
		});
	}

	/**
	 * Reset deletion jobs orphaned in "running" by a crash back to a re-pickable
	 * state. Resume is idempotent: PDS deletes for already-removed records are
	 * no-ops (isAtprotoRecordMissingError), and resume continues from the persisted
	 * currentStep. Crucially this also un-wedges the user: createDeletionJob's
	 * Conflict guard counts the job as active (waiting_retry is an active
	 * status), but the worker can now pick it up again instead of it sitting in
	 * "running" forever.
	 */
	async reapStaleRunningJobs(): Promise<void> {
		const threshold = dbDateFromNow(-STALE_RUNNING_MS);
		const result = await this.prisma.backgroundJob.updateMany({
			where: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				status: "running",
				updatedAt: { lt: threshold },
			},
			data: {
				status: "waiting_retry",
				nextRunAt: dbNow(),
				lastError: "Recovered after the worker was interrupted. Resuming.",
			},
		});
		if (result.count > 0) {
			this.logger.warn(
				`Reaped ${result.count} stale running account-deletion job(s) back to waiting_retry.`,
			);
		}
	}

	async processNextDeletionJob(): Promise<void> {
		const job = await this.prisma.backgroundJob.findFirst({
			where: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				status: { in: ACTIVE_DELETION_STATUSES },
				nextRunAt: { lte: dbNow() },
			},
			orderBy: [{ nextRunAt: "asc" }, { createdAt: "asc" }],
		});

		if (!job) {
			return;
		}

		await this.processDeletionJob(job.id);
	}

	private async processDeletionJob(jobId: string): Promise<void> {
		const job = await this.prisma.backgroundJob.findUnique({
			where: { id: jobId },
		});
		if (!job || job.status === "completed" || job.status === "failed") {
			return;
		}

		const jobData = parseAccountDeletionData(job.data);

		await this.prisma.backgroundJob.update({
			where: { id: job.id },
			data: {
				status: "running",
				startedAt: job.startedAt ?? dbNow(),
				lastError: null,
			},
		});

		try {
			await this.watchPrivacy.stopForAccountDeletion(job.userDid);
			if (jobData.deletePdsData && jobData.currentStep !== "db_cleanup") {
				let finished: boolean;
				try {
					finished = await this.deletePdsRecordsWithProgress(
						job.id,
						job.userDid,
						jobData,
					);
				} catch (error) {
					const rejection = pdsRequestError(error);
					if (rejection?.upstreamStatus !== 429) throw error;
					await this.deferRateLimitedDeletion(
						job.id,
						jobData,
						rejection.retrySeconds,
					);
					return;
				}
				jobData.rateLimitRetries = undefined;

				if (!finished) {
					// Bounded batch done but more PDS records remain. Persist
					// progress (incl. currentStep so we resume mid-pipeline) and
					// yield the worker so other jobs get a turn. Re-pickable on the
					// next tick via an immediate nextRunAt.
					await this.prisma.backgroundJob.update({
						where: { id: job.id },
						data: {
							status: "waiting_retry",
							nextRunAt: dbNow(),
							data: { ...jobData },
						},
					});
					return;
				}
			}

			// A crash or retry at this point must not re-enter PDS cleanup. Report
			// completion only in the same transaction that removes the local user.
			await this.updateJobData(job.id, jobData, { currentStep: "db_cleanup" });
			await this.deleteLocalAccount(job.userDid, {
				job: { id: job.id, data: jobData },
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.logger.error(
				`Account deletion job ${job.id} failed: ${message}`,
				error instanceof Error ? error.stack : undefined,
			);
			await this.prisma.backgroundJob.update({
				where: { id: job.id },
				data: {
					status: "failed",
					lastError: message,
					completedAt: dbNow(),
				},
			});
		}
	}

	private async deferRateLimitedDeletion(
		jobId: string,
		jobData: AccountDeletionJobData,
		retrySeconds: number,
	): Promise<void> {
		const retries = jobData.rateLimitRetries ?? 0;
		// Back off across repeated rejections even if the PDS omitted a reset time.
		const waitSeconds = Math.max(60 * 2 ** retries, retrySeconds);
		const nextRunMs = nowMs() + waitSeconds * 1000;
		if (
			retries >= MAX_CONSECUTIVE_RATE_LIMIT_RETRIES ||
			!(nextRunMs <= MAX_EPOCH_MS)
		) {
			throw new Error(
				"Your data store kept rate limiting account deletion. Please try again later from Settings.",
			);
		}

		const nextRunAt = dbDateFromMs(nextRunMs);
		// Re-list remaining PDS records and keep the cursor for local blog mirrors.
		// Include writes that succeeded before the rejection, even if not yet flushed.
		jobData.stepBaseline = jobData.deletedRecords;
		jobData.rateLimitRetries = retries + 1;
		await this.prisma.backgroundJob.update({
			where: { id: jobId },
			data: {
				status: "waiting_retry",
				nextRunAt,
				lastError: RATE_LIMIT_WAIT_MESSAGE,
				data: { ...jobData },
			},
		});
		this.logger.warn(
			`Account deletion job ${jobId} was rate limited; retry at ${nextRunAt.toISOString()} (attempt ${jobData.rateLimitRetries})`,
		);
	}

	/**
	 * Delete the user's PDS records, bounded to DELETION_BATCH_SIZE records per
	 * call so a huge account doesn't monopolize the single-instance worker.
	 *
	 * Resumes from jobData.currentStep: earlier steps are skipped (their records
	 * are already deleted). Within a step we re-list/re-query each tick and rely
	 * on idempotency — tryDeleteRecord treats missing records as success
	 * (isAtprotoRecordMissingError), so re-running deletes nothing twice.
	 *
	 * Returns true when all PDS steps are complete, false when the per-tick
	 * budget was exhausted and the caller should yield and reschedule.
	 */
	private async deletePdsRecordsWithProgress(
		jobId: string,
		userDid: string,
		jobData: AccountDeletionJobData,
	): Promise<boolean> {
		const session = await this.restoreSession(userDid);
		if (!session) {
			throw new Error(
				"Your sign-in session expired. Could not delete PDS data.",
			);
		}

		const user = await this.prisma.user.findUnique({
			where: { did: userDid },
			select: { privateSettingsHasCopy: true, watchPrivacyManaged: true },
		});
		if (user?.watchPrivacyManaged) {
			const complete = await this.watchPrivacy.withAccountLock(
				userDid,
				async (_tx, signal) => {
					const pds = new WatchMigrationPds(
						userDid,
						requireWatchSession(session),
						signal,
					);
					try {
						await pds.assertExistingPrivate();
					} catch (error) {
						if (
							error instanceof WatchMigrationPdsError &&
							["SpaceNotFound", "SpaceDeleted"].includes(error.code)
						)
							return true;
						throw error;
					}
					for (const collection of WATCH_COLLECTIONS) {
						const page = await pds.list(collection, true, undefined, 20);
						if (page.records.length) {
							for (const record of page.records) {
								await pds.deletePrivate(record, record.cid);
								jobData.rateLimitRetries = undefined;
							}
							return false;
						}
					}
					return true;
				},
				{
					operationName:
						"account-deletion.deletePdsRecordsWithProgress.watches",
				},
			);
			if (!complete) return false;
		}
		const scopes = await this.prisma.privacyScope.findMany({
			where: { userDid, managed: true },
		});
		for (const scope of scopes) {
			if (
				scope.category !== "library" &&
				scope.category !== "notes" &&
				scope.category !== "lists"
			)
				throw new Error("Invalid private content category");
			const config = privacyRepositoryConfig(
				scope.category,
				scope.listRkey ?? undefined,
			);
			const complete = await this.watchPrivacy.withAccountLock(
				userDid,
				async (_tx, signal) => {
					const pds = new WatchMigrationPds(
						userDid,
						requireWatchSession(session),
						signal,
						config,
					);
					try {
						await pds.assertExistingPrivate();
					} catch (error) {
						if (
							error instanceof WatchMigrationPdsError &&
							["SpaceNotFound", "SpaceDeleted"].includes(error.code)
						)
							return true;
						throw error;
					}
					for (const collection of config.collections) {
						const page = await pds.list(collection, true, undefined, 20);
						if (page.records.length) {
							for (const record of page.records) {
								await pds.deletePrivate(record, record.cid);
								jobData.rateLimitRetries = undefined;
							}
							return false;
						}
					}
					return true;
				},
				{
					operationName:
						"account-deletion.deletePdsRecordsWithProgress.content",
				},
			);
			if (!complete) return false;
		}
		if (user?.privateSettingsHasCopy) {
			// Never claim all PDS data was removed while leaving a known private copy.
			// A disconnected account must reconnect before retrying this job.
			await this.privateSettings.delete(userDid, session);
			jobData.rateLimitRetries = undefined;
			await this.prisma.user.update({
				where: { did: userDid },
				data: { privateSettingsHasCopy: false },
			});
		}

		const agent = new Agent(
			session as unknown as ConstructorParameters<typeof Agent>[0],
		);

		const budget = { remaining: DELETION_BATCH_SIZE, sinceFlush: 0 };
		const startStep = this.resolveStartStepIndex(jobData.currentStep);

		for (let i = startStep; i < PDS_DELETION_STEPS.length; i++) {
			const step = PDS_DELETION_STEPS[i];

			// Mark the step we're entering before doing work, so a crash mid-step
			// resumes at this step (idempotent re-delete) rather than skipping it.
			// On a genuinely new step, snapshot the deletedRecords baseline; on a
			// resume into the same step we keep the persisted baseline so progress
			// is recomputed (not double-counted) as the step is re-walked.
			if (jobData.currentStep !== step) {
				jobData.stepBaseline = jobData.deletedRecords;
				jobData.stepCursor = undefined;
				await this.updateJobData(jobId, jobData, { currentStep: step });
			}

			const done = await this.runDeletionStep(
				step,
				agent,
				session.did,
				userDid,
				jobId,
				jobData,
				budget,
			);

			if (!done) {
				// Per-tick budget exhausted partway through this step. Persist
				// the accumulated baseline and signal the caller to yield + reschedule.
				// PDS-backed steps will list only records that still exist; locally
				// sourced mirror records resume after stepCursor.
				jobData.stepBaseline = jobData.deletedRecords;
				await this.updateJobData(jobId, jobData);
				return false;
			}
		}

		await this.updateJobData(jobId, jobData);
		return true;
	}

	private resolveStartStepIndex(currentStep: string | undefined): number {
		if (!currentStep) {
			return 0;
		}
		const index = PDS_DELETION_STEPS.indexOf(currentStep as PdsDeletionStep);
		return index >= 0 ? index : 0;
	}

	/**
	 * Run a single PDS deletion step, consuming from the shared per-tick budget.
	 * Returns true if the step completed, false if the budget ran out mid-step.
	 */
	private async runDeletionStep(
		step: PdsDeletionStep,
		agent: Agent,
		repoDid: string,
		userDid: string,
		jobId: string,
		jobData: AccountDeletionJobData,
		budget: { remaining: number; sinceFlush: number },
	): Promise<boolean> {
		// Progress within a step is derived from this baseline so a resumed run
		// that re-walks the step recomputes deletedRecords instead of inflating it.
		const stepBaseline = jobData.stepBaseline ?? jobData.deletedRecords;

		if (step === "profile") {
			if (budget.remaining <= 0) {
				return false;
			}
			const removed = await this.tryDeleteRecord(
				agent,
				repoDid,
				PROFILE_COLLECTION,
				"self",
				"Failed to delete profile record from PDS",
			);
			if (removed) jobData.rateLimitRetries = undefined;
			jobData.deletedRecords = stepBaseline + 1;
			budget.remaining--;
			return true;
		}

		const { collection, rkeys, complete } = await this.collectStepRkeys(
			step,
			agent,
			repoDid,
			userDid,
			jobId,
			jobData,
			budget.remaining,
		);

		let processedInStep = 0;
		if (BATCHED_STEPS.has(step)) {
			const batch = rkeys.slice(0, budget.remaining);
			// A rate limit can have room for fewer than 200 writes. After a rejection
			// use smaller batches, down to one record, so the job keeps moving.
			const size = Math.max(
				1,
				Math.floor(DELETION_BATCH_SIZE / 4 ** (jobData.rateLimitRetries ?? 0)),
			);
			for (let start = 0; start < batch.length; start += size) {
				await this.deleteRecordBatch(
					agent,
					repoDid,
					collection,
					batch.slice(start, start + size),
					step,
					async (count, removed) => {
						if (removed) jobData.rateLimitRetries = undefined;
						processedInStep += count;
						jobData.deletedRecords = stepBaseline + processedInStep;
						budget.remaining -= count;
						budget.sinceFlush += count;
						if (budget.sinceFlush >= PROGRESS_FLUSH_EVERY) {
							budget.sinceFlush = 0;
							await this.updateJobData(jobId, jobData);
						}
					},
				);
			}
			return complete && batch.length === rkeys.length;
		}

		for (const rkey of rkeys) {
			if (budget.remaining <= 0) {
				return false;
			}
			const removed = await this.tryDeleteRecord(
				agent,
				repoDid,
				collection,
				rkey,
				`Failed to delete ${step} record ${rkey} from PDS`,
			);
			if (removed) jobData.rateLimitRetries = undefined;
			if (step === "blog_mirrors") {
				jobData.stepCursor = rkey;
			}
			processedInStep++;
			jobData.deletedRecords = stepBaseline + processedInStep;
			budget.remaining--;
			budget.sinceFlush++;

			if (budget.sinceFlush >= PROGRESS_FLUSH_EVERY) {
				budget.sinceFlush = 0;
				await this.updateJobData(jobId, jobData);
			}
		}

		return true;
	}

	/**
	 * Delete these records with one applyWrites and report what is confirmed
	 * absent through onDeleted.
	 *
	 * The PDS applies a batch whole or not at all, so one missing record rejects
	 * every delete in it, and a lost reply leaves its outcome unknown. Neither
	 * says anything about a single record: a failed batch is split, down to single
	 * deletes, which are safe to repeat and decide each record alone. When the PDS
	 * refuses a record, the others are still deleted before this throws.
	 */
	private async deleteRecordBatch(
		agent: Agent,
		repoDid: string,
		collection: string,
		rkeys: string[],
		step: PdsDeletionStep,
		onDeleted: (count: number, removed: boolean) => Promise<void>,
	): Promise<void> {
		const refusals: unknown[] = [];
		const attempt = async (part: string[], isRetry: boolean): Promise<void> => {
			let failure: unknown;
			let removed = true;
			try {
				if (part.length === 1) {
					removed = await this.tryDeleteRecord(
						agent,
						repoDid,
						collection,
						part[0],
						`Failed to delete ${step} record ${part[0]} from PDS`,
					);
				} else {
					await agent.com.atproto.repo.applyWrites({
						repo: repoDid,
						writes: part.map((rkey) => ({
							$type: "com.atproto.repo.applyWrites#delete" as const,
							collection,
							rkey,
						})),
					});
				}
			} catch (error) {
				failure =
					part.length === 1
						? error
						: new Error(
								`Failed to delete ${part.length} ${step} records from PDS: ${this.getErrorMessage(error)}`,
								{ cause: error },
							);
			}
			if (!failure) return onDeleted(part.length, removed);

			// XRPC reports a request without a usable answer as status 1 or 2.
			const status = (failure as { cause?: { status?: number } }).cause?.status;
			const answered = status !== undefined && status >= 400;
			// Splitting only adds requests to a rate limit. A lost connection is
			// worth one more try; a second one means the PDS is unreachable.
			if (pdsRequestError(failure)?.upstreamStatus === 429) throw failure;
			if (!answered && (isRetry || part.length === 1)) throw failure;

			if (part.length === 1) {
				refusals.push(failure);
				if (refusals.length >= MAX_REFUSED_RECORDS) throw refusals[0];
				return;
			}
			// The upstream message can name records, so log only its status.
			this.logger.warn(
				`Batch of ${part.length} ${step} deletes failed (${status ?? "no response"}); retrying in smaller parts`,
			);
			const size = part.length > DELETION_RETRY_SIZE ? DELETION_RETRY_SIZE : 1;
			for (let start = 0; start < part.length; start += size)
				await attempt(part.slice(start, start + size), true);
		};
		await attempt(rkeys, false);
		if (refusals.length) throw refusals[0];
	}

	/**
	 * Find the records a step still has to delete. Batched steps list no more than
	 * the `wanted` records this tick can delete, except once to count a collection
	 * for the total. `complete` means there are none beyond those returned.
	 */
	private async collectStepRkeys(
		step: Exclude<PdsDeletionStep, "profile">,
		agent: Agent,
		repoDid: string,
		userDid: string,
		jobId: string,
		jobData: AccountDeletionJobData,
		wanted: number,
	): Promise<{ collection: string; rkeys: string[]; complete: boolean }> {
		const wantedAfterCount = jobData.countedDynamicSteps?.includes(step)
			? wanted
			: undefined;
		switch (step) {
			case "movies":
				return this.listCollectionRecordKeys(
					agent,
					repoDid,
					MOVIE_COLLECTION,
					wanted,
				);
			case "episodes":
				return this.listCollectionRecordKeys(
					agent,
					repoDid,
					EPISODE_COLLECTION,
					wanted,
				);
			case "library_items": {
				const result = await this.listCollectionRecordKeys(
					agent,
					repoDid,
					LIBRARY_ITEM_COLLECTION,
					wantedAfterCount,
				);
				await this.reconcileDynamicTotal(
					jobId,
					jobData,
					"library_items",
					result.rkeys.length,
				);
				return result;
			}
			case "ratings":
				return this.listCollectionRecordKeys(
					agent,
					repoDid,
					RATING_COLLECTION,
					wanted,
				);
			case "follows":
				return this.listCollectionRecordKeys(
					agent,
					repoDid,
					FOLLOW_COLLECTION,
					wanted,
				);
			case "notes":
				return this.listCollectionRecordKeys(
					agent,
					repoDid,
					NOTE_COLLECTION,
					wanted,
				);
			case "reviews":
				return this.listCollectionRecordKeys(agent, repoDid, REVIEW_COLLECTION);
			case "review_likes": {
				const result = await this.listCollectionRecordKeys(
					agent,
					repoDid,
					REVIEW_LIKE_COLLECTION,
					wantedAfterCount,
				);
				await this.reconcileDynamicTotal(
					jobId,
					jobData,
					"review_likes",
					result.rkeys.length,
				);
				return result;
			}
			case "blog_mirrors": {
				// Delete opnshelf-authored blog-mirror documents (ADR-0013). The
				// mirror reuses the review rkey. We do NOT touch the user-owned
				// site.standard.publication these point at — opnshelf never minted it.
				const rows = await this.prisma.review.findMany({
					where: { userDid, blogDocumentUri: { not: null } },
					select: { rkey: true },
				});
				const rkeys = rows
					.map((row) => row.rkey)
					.sort()
					.filter((rkey) => !jobData.stepCursor || rkey > jobData.stepCursor);
				return {
					collection: DOCUMENT_COLLECTION,
					rkeys,
					complete: true,
				};
			}
			case "list_items": {
				const result = await this.listCollectionRecordKeys(
					agent,
					repoDid,
					LIST_ITEM_COLLECTION,
					wantedAfterCount,
				);
				await this.reconcileDynamicTotal(
					jobId,
					jobData,
					"list_items",
					result.rkeys.length,
				);
				return result;
			}
			case "lists": {
				const result = await this.listCollectionRecordKeys(
					agent,
					repoDid,
					LIST_COLLECTION,
					wantedAfterCount,
				);
				await this.reconcileDynamicTotal(
					jobId,
					jobData,
					"lists",
					result.rkeys.length,
				);
				return result;
			}
		}
	}

	private async listCollectionRecordKeys(
		agent: Agent,
		repoDid: string,
		collection: string,
		wanted = Number.POSITIVE_INFINITY,
	): Promise<{ collection: string; rkeys: string[]; complete: boolean }> {
		const listed = await this.listRepoRecordKeys(
			agent,
			repoDid,
			collection,
			wanted,
		);
		return { collection, ...listed };
	}

	/**
	 * Collections absent from the local deletion estimate are counted dynamically
	 * from the PDS. Add their count to totalRecords exactly once, even
	 * across resumes, by tracking which dynamic steps we've already counted.
	 */
	private async reconcileDynamicTotal(
		jobId: string,
		jobData: AccountDeletionJobData,
		step: "library_items" | "review_likes" | "list_items" | "lists",
		count: number,
	): Promise<void> {
		const counted = jobData.countedDynamicSteps ?? [];
		if (counted.includes(step)) {
			return;
		}
		jobData.totalRecords += count;
		jobData.countedDynamicSteps = [...counted, step];
		await this.updateJobData(jobId, jobData);
	}

	private async updateJobData(
		jobId: string,
		jobData: AccountDeletionJobData,
		overrides?: Partial<AccountDeletionJobData>,
	): Promise<void> {
		if (overrides) {
			Object.assign(jobData, overrides);
		}
		await this.prisma.backgroundJob.update({
			where: { id: jobId },
			data: { data: { ...jobData } },
		});
	}

	private async tryDeleteRecord(
		agent: Agent,
		repoDid: string,
		collection: string,
		rkey: string,
		warnPrefix: string,
	) {
		try {
			await agent.com.atproto.repo.deleteRecord({
				repo: repoDid,
				collection,
				rkey,
			});
			return true;
		} catch (error) {
			if (isAtprotoRecordMissingError(error)) {
				return false;
			}
			throw new Error(`${warnPrefix}: ${this.getErrorMessage(error)}`, {
				cause: error,
			});
		}
	}

	private async listRepoRecordKeys(
		agent: Agent,
		repoDid: string,
		collection: string,
		wanted: number,
	): Promise<{ rkeys: string[]; complete: boolean }> {
		const rkeys: string[] = [];
		let cursor: string | undefined;

		try {
			do {
				const response = await agent.com.atproto.repo.listRecords({
					repo: repoDid,
					collection,
					limit: RECORDS_PAGE_SIZE,
					cursor,
				});

				for (const record of response.data.records) {
					rkeys.push(this.extractRkeyFromUri(record.uri, repoDid, collection));
				}

				cursor = response.data.cursor;
			} while (cursor && rkeys.length < wanted);
		} catch (error) {
			throw new Error(
				`Failed to list ${collection} records from PDS for user ${repoDid}: ${this.getErrorMessage(error)}`,
				{ cause: error },
			);
		}

		return { rkeys, complete: !cursor };
	}

	private extractRkeyFromUri(
		uri: string,
		repoDid: string,
		collection: string,
	): string {
		const prefix = `at://${repoDid}/${collection}/`;

		if (!uri.startsWith(prefix)) {
			throw new Error(`Unexpected record URI returned from PDS: ${uri}`);
		}

		return uri.slice(prefix.length);
	}

	private async restoreSession(userDid: string): Promise<ATSession | null> {
		try {
			const session = await this.authService.restore(userDid);
			return session ? (session as unknown as ATSession) : null;
		} catch (error) {
			const rejection = pdsRequestError(error);
			if (rejection?.upstreamStatus === 429) throw rejection;
			this.logger.warn(
				`Failed to restore auth session for ${userDid}: ${error instanceof Error ? error.message : String(error)}`,
			);
			return null;
		}
	}

	private getErrorMessage(error: unknown): string {
		return error instanceof Error ? error.message : String(error);
	}
}
