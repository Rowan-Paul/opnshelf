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
// Persist progress once at least this many records were deleted (instead of
// after every single record) to avoid thousands of DB writes in one run.
const PROGRESS_FLUSH_EVERY = 50;
// Delete at most this many records per worker tick, then yield so other jobs
// (privacy changes + other deletions) get a turn instead of being starved.
// It is also the most writes one com.atproto.repo.applyWrites may hold.
const DELETION_BATCH_SIZE = 200;
// A failed batch is retried in parts of this size, then record by record.
const DELETION_RETRY_SIZE = 20;
// Refused records one tick steps over before it gives up. Below the batch size,
// so a tick that yields has always deleted something.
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

const STEP_COLLECTIONS = {
	movies: MOVIE_COLLECTION,
	episodes: EPISODE_COLLECTION,
	library_items: LIBRARY_ITEM_COLLECTION,
	ratings: RATING_COLLECTION,
	follows: FOLLOW_COLLECTION,
	notes: NOTE_COLLECTION,
	reviews: REVIEW_COLLECTION,
	review_likes: REVIEW_LIKE_COLLECTION,
	blog_mirrors: DOCUMENT_COLLECTION,
	list_items: LIST_ITEM_COLLECTION,
	lists: LIST_COLLECTION,
	profile: PROFILE_COLLECTION,
} satisfies Record<PdsDeletionStep, string>;
// Steps whose records are found by listing the User's own repository. A blog
// mirror shares its collection with documents Opnshelf did not write, so mirrors
// only ever come from local Reviews.
type ListedStep = Exclude<PdsDeletionStep, "blog_mirrors" | "profile">;
const LISTED_STEPS = PDS_DELETION_STEPS.filter(
	(step): step is ListedStep => step !== "blog_mirrors" && step !== "profile",
);
// Listed steps missing from the local estimate; the first listing counts them.
const DYNAMIC_STEPS: readonly ListedStep[] = [
	"library_items",
	"review_likes",
	"list_items",
	"lists",
];

/** What one worker tick shares between its steps. */
interface DeletionTick {
	agent: Agent;
	repoDid: string;
	userDid: string;
	jobId: string;
	jobData: AccountDeletionJobData;
	remaining: number;
	sinceFlush: number;
	refused: number;
}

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
					where: { userDid: did, type: LIST_ADD_RETRY_JOB },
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

		// A failed job may have deleted the Reviews but not all their blog mirrors.
		// Only that job still knows them.
		const previous = await this.getCurrentDeletionJob(did);
		const pendingMirrors =
			previous?.status === "failed"
				? parseAccountDeletionData(previous.data).pendingMirrors
				: undefined;

		return this.prisma.backgroundJob.create({
			data: {
				type: ACCOUNT_DELETION_JOB_TYPE,
				userDid: did,
				status: "queued",
				data: buildAccountDeletionData({
					deletePdsData,
					totalRecords,
					pendingMirrors,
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
		// jobData includes writes that succeeded before the rejection, even if not
		// yet flushed, and the cursor for local blog mirrors.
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
	 * are already deleted). Within a step each tick lists only as many records as
	 * it may delete, from the start: deleted records are gone from the listing, so
	 * a tick needs no cursor and a crash loses nothing. A record already missing
	 * counts as success, so re-running deletes nothing twice.
	 *
	 * A record the PDS refuses to delete is stepped over so it cannot hold back
	 * the others. The profile step finds it again and fails the job.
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

		const tick: DeletionTick = {
			agent,
			repoDid: session.did,
			userDid,
			jobId,
			jobData,
			remaining: DELETION_BATCH_SIZE,
			sinceFlush: 0,
			refused: 0,
		};
		const startStep = this.resolveStartStepIndex(jobData.currentStep);

		for (let i = startStep; i < PDS_DELETION_STEPS.length; i++) {
			const step = PDS_DELETION_STEPS[i];

			// Mark the step we're entering before doing work, so a crash mid-step
			// resumes at this step (idempotent re-delete) rather than skipping it.
			const entering = jobData.currentStep !== step;
			if (entering) jobData.stepCursor = undefined;
			// Ingestion removes a local Review, and with it the only pointer to its
			// blog mirror, once the Review record is gone. Save the mirrors first.
			const savesMirrors =
				(step === "reviews" || step === "blog_mirrors") &&
				(entering || !jobData.pendingMirrors);
			if (savesMirrors) await this.addPendingMirrors(userDid, jobData);
			if (entering || savesMirrors)
				await this.updateJobData(jobId, jobData, { currentStep: step });

			if (!(await this.runDeletionStep(step, tick))) {
				// Per-tick budget exhausted partway through this step. Persist the
				// progress and signal the caller to yield + reschedule.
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
		tick: DeletionTick,
	): Promise<boolean> {
		if (tick.remaining <= 0) return false;
		if (step === "profile") return this.finishPdsDeletion(tick);
		if (step === "blog_mirrors") return this.deleteBlogMirrors(tick);
		return (await this.deleteListedRecords(step, tick)).done;
	}

	/** Delete the records of one collection that fit in this tick. */
	private async deleteListedRecords(
		step: ListedStep,
		tick: DeletionTick,
	): Promise<{ done: boolean; refusal?: unknown }> {
		const { jobData } = tick;
		const uncounted =
			DYNAMIC_STEPS.includes(step) &&
			!jobData.countedDynamicSteps?.includes(step);
		// Counting a collection needs all of it, once. Otherwise list only what
		// this tick can delete.
		const { rkeys, complete } = await this.listRepoRecordKeys(
			tick.agent,
			tick.repoDid,
			STEP_COLLECTIONS[step],
			uncounted ? Number.POSITIVE_INFINITY : tick.remaining,
		);
		if (uncounted) await this.addDynamicTotal(tick, step, rkeys.length);

		const batch = rkeys.slice(0, tick.remaining);
		const refusal = await this.deleteRecords(step, batch, tick);
		return { done: complete && batch.length === rkeys.length, refusal };
	}

	/**
	 * Remember the opnshelf-authored blog-mirror documents (ADR-0013) still to be
	 * deleted. The mirror reuses the review rkey. We do NOT touch the user-owned
	 * site.standard.publication these point at — opnshelf never minted it.
	 */
	private async addPendingMirrors(
		userDid: string,
		jobData: AccountDeletionJobData,
	): Promise<void> {
		const rows = await this.prisma.review.findMany({
			where: { userDid, blogDocumentUri: { not: null } },
			select: { rkey: true },
		});
		jobData.pendingMirrors = [
			...new Set([
				...(jobData.pendingMirrors ?? []),
				...rows.map((row) => row.rkey),
			]),
		].sort();
	}

	private async deleteBlogMirrors(tick: DeletionTick): Promise<boolean> {
		const { stepCursor, pendingMirrors = [] } = tick.jobData;
		// The cursor steps past mirrors the PDS refused; they stay pending.
		const rkeys = pendingMirrors.filter(
			(rkey) => !stepCursor || rkey > stepCursor,
		);
		const batch = rkeys.slice(0, tick.remaining);
		await this.deleteRecords("blog_mirrors", batch, tick);
		return batch.length === rkeys.length;
	}

	/**
	 * The last look before local account data goes. Records can appear in a
	 * collection after its step finished, and a refused record is still there, so
	 * go over every collection again. Only then delete the profile record. The job
	 * fails instead while the PDS still refuses a record.
	 */
	private async finishPdsDeletion(tick: DeletionTick): Promise<boolean> {
		let refusal: unknown;
		for (const step of LISTED_STEPS) {
			if (tick.remaining <= 0) return false;
			const result = await this.deleteListedRecords(step, tick);
			refusal ??= result.refusal;
			if (!result.done) return false;
		}
		const { pendingMirrors = [] } = tick.jobData;
		const mirrors = pendingMirrors.slice(0, tick.remaining);
		const mirrorRefusal = await this.deleteRecords(
			"blog_mirrors",
			mirrors,
			tick,
		);
		if (mirrors.length < pendingMirrors.length) return false;
		refusal ??= mirrorRefusal;
		if (refusal) throw refusal;

		if (tick.remaining <= 0) return false;
		await this.tryDeleteRecord(tick, "profile", "self");
		tick.jobData.deletedRecords++;
		tick.remaining--;
		return true;
	}

	/**
	 * Delete these records, at most one tick's worth, and return the first
	 * refusal. Every record is counted only once it is confirmed absent.
	 *
	 * The PDS applies a batch whole or not at all, so one missing record rejects
	 * every delete in it, and a lost reply leaves its outcome unknown. Neither
	 * says anything about a single record: a failed batch is split, down to single
	 * deletes, which are safe to repeat and decide each record alone.
	 */
	private async deleteRecords(
		step: Exclude<PdsDeletionStep, "profile">,
		rkeys: string[],
		tick: DeletionTick,
	): Promise<unknown> {
		// A rate limit can have room for fewer than 200 writes. After a rejection
		// use smaller batches, down to one record, so the job keeps moving.
		const size = Math.max(
			1,
			Math.floor(
				DELETION_BATCH_SIZE / 4 ** (tick.jobData.rateLimitRetries ?? 0),
			),
		);
		let refusal: unknown;
		for (let start = 0; start < rkeys.length; start += size) {
			const failure = await this.deleteBatch(
				step,
				rkeys.slice(start, start + size),
				tick,
			);
			refusal ??= failure;
		}
		return refusal;
	}

	private async deleteBatch(
		step: Exclude<PdsDeletionStep, "profile">,
		rkeys: string[],
		tick: DeletionTick,
		isRetry = false,
	): Promise<unknown> {
		if (rkeys.length === 1) {
			let refusal: unknown;
			try {
				await this.tryDeleteRecord(tick, step, rkeys[0]);
			} catch (error) {
				if (!this.isRefusal(error)) throw error;
				refusal = error;
			}
			await this.recordHandled(step, rkeys, tick, refusal);
			return refusal;
		}

		let failure: Error | undefined;
		try {
			await tick.agent.com.atproto.repo.applyWrites({
				repo: tick.repoDid,
				writes: rkeys.map((rkey) => ({
					$type: "com.atproto.repo.applyWrites#delete" as const,
					collection: STEP_COLLECTIONS[step],
					rkey,
				})),
			});
		} catch (error) {
			failure = new Error(
				`Failed to delete ${rkeys.length} ${step} records from PDS: ${this.getErrorMessage(error)}`,
				{ cause: error },
			);
		}
		if (!failure) {
			tick.jobData.rateLimitRetries = undefined;
			await this.recordHandled(step, rkeys, tick);
			return undefined;
		}

		// Splitting only adds requests to a rate limit. A lost connection is worth
		// one more try; a second one in a row means the PDS is unreachable.
		if (pdsRequestError(failure)?.upstreamStatus === 429) throw failure;
		if (isRetry && !this.isRefusal(failure)) throw failure;

		// The upstream message can name records, so log only its status.
		this.logger.warn(
			`Account deletion job ${tick.jobId}: batch of ${rkeys.length} ${step} deletes failed (${this.causeStatus(failure) ?? "no response"}); retrying in smaller parts`,
		);
		const size = rkeys.length > DELETION_RETRY_SIZE ? DELETION_RETRY_SIZE : 1;
		let refusal: unknown;
		for (let start = 0; start < rkeys.length; start += size) {
			const partRefusal = await this.deleteBatch(
				step,
				rkeys.slice(start, start + size),
				tick,
				true,
			);
			refusal ??= partRefusal;
		}
		return refusal;
	}

	/** Book records the PDS answered for: confirmed absent, or one it refused. */
	private async recordHandled(
		step: Exclude<PdsDeletionStep, "profile">,
		rkeys: string[],
		tick: DeletionTick,
		refusal?: unknown,
	): Promise<void> {
		const { jobData } = tick;
		tick.remaining -= rkeys.length;
		if (step === "blog_mirrors") {
			jobData.stepCursor = rkeys.at(-1);
			if (!refusal)
				jobData.pendingMirrors = jobData.pendingMirrors?.filter(
					(rkey) => !rkeys.includes(rkey),
				);
		}
		if (refusal) {
			// Many refusals are not a bad record but a PDS that deletes nothing.
			if (++tick.refused >= MAX_REFUSED_RECORDS) throw refusal;
		} else {
			jobData.deletedRecords += rkeys.length;
		}
		tick.sinceFlush += rkeys.length;
		if (tick.sinceFlush >= PROGRESS_FLUSH_EVERY) {
			tick.sinceFlush = 0;
			await this.updateJobData(tick.jobId, jobData);
		}
	}

	/** The PDS answered and said no, for a reason other than its rate limit. */
	private isRefusal(error: unknown): boolean {
		return (
			(this.causeStatus(error) ?? 0) >= 400 &&
			pdsRequestError(error)?.upstreamStatus !== 429
		);
	}

	/** The HTTP status behind a wrapped PDS error. XRPC reports a request that got
	 * no usable answer as status 1 or 2. */
	private causeStatus(error: unknown): number | undefined {
		const cause = (error as { cause?: { status?: unknown } } | undefined)
			?.cause;
		return typeof cause?.status === "number" ? cause.status : undefined;
	}

	/**
	 * Collections absent from the local deletion estimate are counted dynamically
	 * from the PDS. Add their count to totalRecords exactly once, even
	 * across resumes, by tracking which dynamic steps we've already counted.
	 */
	private async addDynamicTotal(
		{ jobId, jobData }: DeletionTick,
		step: ListedStep,
		count: number,
	): Promise<void> {
		jobData.totalRecords += count;
		jobData.countedDynamicSteps = [
			...(jobData.countedDynamicSteps ?? []),
			step,
		];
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

	/** Delete one record. A record that is already missing counts as deleted. */
	private async tryDeleteRecord(
		{ agent, repoDid, jobData }: DeletionTick,
		step: PdsDeletionStep,
		rkey: string,
	): Promise<void> {
		try {
			await agent.com.atproto.repo.deleteRecord({
				repo: repoDid,
				collection: STEP_COLLECTIONS[step],
				rkey,
			});
			jobData.rateLimitRetries = undefined;
		} catch (error) {
			if (isAtprotoRecordMissingError(error)) return;
			throw new Error(
				`Failed to delete ${step} record ${rkey} from PDS: ${this.getErrorMessage(error)}`,
				{ cause: error },
			);
		}
	}

	/** List record keys from the start of a collection until there are `wanted`.
	 * `complete` means the collection holds no records beyond those returned. */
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
