import {
	createWatchAgent,
	type WatchAgent,
	watchOperation,
} from "../privacy/watch-operation";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
import { spaceUri } from "../privacy/space-uri";
import { isSocketFailure } from "../common/pds-transport-error";
import {
	pdsRequestError,
	withPdsWriteRateLimit,
} from "../common/pds-request-error";
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Prisma } from "../generated/client";
import { updateWatchDate } from "../common/update-watch-date";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { requestContext } from "../common/request-id";
import { $nsid as COLLECTION } from "../lexicons/xyz/opnshelf/episode";
import type { Main as EpisodeRecord } from "../lexicons/xyz/opnshelf/episode.defs";
import { PrismaService } from "../prisma/prisma.service";
import {
	buildEpisodeWatchRecord,
	eligibleEpisodes,
	resolveWatchedAt,
} from "./episode-watch-record";
import { ShowCatalogueService } from "./show-catalogue.service";
import { ShowsTmdbService } from "./shows-tmdb.service";
import { watchDateOrderBy } from "../common/watch-ordering";
import { isBackground } from "../tmdb/tmdb-pacer";
import { dbDateOf, nowMs } from "../common/time";

export interface ATSession {
	did: string;
}

type WrittenEpisode = {
	uri: string;
	cid: string;
	rkey: string;
	seasonNumber: number;
	episodeNumber: number;
};

const isRateLimited = (error: unknown) =>
	pdsRequestError(error)?.upstreamStatus === 429;

/**
 * Episode Watch writes: the PDS record is the source of truth, and the
 * TrackedEpisode row is the local index of it. Every method here does the PDS
 * write first and then mirrors it locally.
 */
@Injectable()
export class EpisodeWatchService {
	private readonly logger = new Logger(EpisodeWatchService.name);
	// Max records per com.atproto.repo.applyWrites call (PDS limit).
	private static readonly PDS_BULK_BATCH_SIZE = 200;
	// Size of the pieces a failed delete batch is split into before its Watches
	// are deleted one at a time. One missing Watch then costs about 30 requests
	// instead of 200, and a batch that fails throughout costs 5% more than 200.
	private static readonly PDS_DELETE_RETRY_SIZE = 20;
	// Attempts at the bulk index INSERT before giving up on a deadlock.
	private static readonly INDEX_DEADLOCK_ATTEMPTS = 3;
	// Longest a save waits for the catalogue refresh. A healthy refresh fits, so
	// progress is current when the client refetches it after the save.
	private static readonly CATALOGUE_WAIT_MS = 3_000;
	private readonly catalogueRefreshes = new Map<string, Promise<void>>();

	constructor(
		private prisma: PrismaService,
		private showsTmdb: ShowsTmdbService,
		private catalogue: ShowCatalogueService,
	) {}

	/**
	 * Refresh a show's catalogue after its Watches reached the PDS. The Watches
	 * are already saved, so a stalled TMDB request (10s timeout, then a retry)
	 * must not hold the response until the client gives up and reports a failed
	 * save (#926). A slow refresh finishes in the background.
	 */
	private async refreshCatalogue(showId: string): Promise<void> {
		// Per TMDB lane: a save must not wait on a sync run's background refresh.
		// Its own refresh takes over the reads they share.
		const key = `${isBackground() ? "background" : "visitor"}:${showId}`;
		let refresh = this.catalogueRefreshes.get(key);
		if (!refresh) {
			refresh = this.catalogue
				.syncShowMetadata(showId)
				.catch((err) =>
					this.logger.warn(
						`Failed to sync metadata for show ${showId}: ${err instanceof Error ? err.message : String(err)}`,
					),
				)
				.finally(() => this.catalogueRefreshes.delete(key));
			this.catalogueRefreshes.set(key, refresh);
		}

		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = await Promise.race([
			refresh.then(() => false),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(
					() => resolve(true),
					EpisodeWatchService.CATALOGUE_WAIT_MS,
				);
			}),
		]);
		clearTimeout(timer);
		if (timedOut) {
			this.logger.warn(
				`Metadata sync for show ${showId} is slow; saving Watches without waiting for it`,
			);
		}
	}

	async markEpisodeWatched(
		_userDid: string,
		session: ATSession,
		showId: string,
		seasonNumber: number,
		episodeNumber: number,
		customWatchedAt?: string | null,
	) {
		const { rkey, record } = buildEpisodeWatchRecord(
			showId,
			seasonNumber,
			episodeNumber,
			customWatchedAt,
		);

		const repo = createWatchAgent(session).com.atproto.repo;
		const target = { repo: session.did, collection: COLLECTION, rkey };
		const data = await repo
			.putRecord({ ...target, record, validate: false })
			.then((response) => response.data)
			.catch(async (error: unknown) => {
				if (!isSocketFailure(error)) throw error;

				// The PDS may have committed the Watch before dropping the reply.
				// Confirm the original key in the same repository; never replay it.
				const confirmed = await repo.getRecord(target).catch(() => undefined);
				const value = confirmed?.data.value;
				const context = watchOperation.getStore();
				const space = context?.repository ?? privacyRepositoryConfig("watches");
				const prefix =
					context?.visibility === "private"
						? `${spaceUri(session.did, space.spaceType, space.skey)}/${session.did}`
						: `at://${session.did}`;
				if (
					!confirmed?.data.cid ||
					confirmed.data.uri !== `${prefix}/${COLLECTION}/${rkey}` ||
					!value ||
					value.$type !== record.$type ||
					value.showId !== record.showId ||
					value.seasonNumber !== record.seasonNumber ||
					value.episodeNumber !== record.episodeNumber ||
					value.source !== record.source ||
					value.createdAt !== record.createdAt ||
					value.watchedAt !== record.watchedAt
				) {
					throw error;
				}
				return { uri: confirmed.data.uri, cid: confirmed.data.cid };
			});

		return { uri: data.uri, cid: data.cid, rkey, record };
	}

	async updateEpisodeWatchDate(
		userDid: string,
		session: ATSession,
		id: string,
		watchedAt: string | null,
	) {
		const tracked = await this.prisma.trackedEpisode.findFirst({
			where: { id, userDid },
		});
		if (!tracked) throw new NotFoundException("Watch not found");
		const data = await updateWatchDate(
			session,
			COLLECTION,
			tracked.rkey,
			watchedAt,
		);
		try {
			await this.prisma.trackedEpisode.updateMany({
				// Do not let a delayed response replace an index already advanced
				// by another edit or the ingester. The PDS still uses last-write-wins.
				where: { id, userDid, cid: tracked.cid },
				data,
			});
		} catch (error) {
			this.logger.warn(
				{ err: error instanceof Error ? error.message : String(error) },
				"Failed to index Watch correction; firehose will catch it",
			);
		}
	}

	async indexTrackedEpisode(
		uri: string,
		cid: string,
		rkey: string,
		userDid: string,
		showId: string,
		seasonNumber: number,
		episodeNumber: number,
		watchedAt: string | undefined,
		preserveExisting = false,
	) {
		const showData = await this.showsTmdb.getShowDetails(showId);

		if (!showData || !showData.id) {
			throw new Error(
				`Failed to fetch show details for showId ${showId}: invalid response from TMDB`,
			);
		}

		const normalizedShowId = showData.id.toString();

		if (normalizedShowId !== showId) {
			this.logger.warn(
				`Show ID mismatch: requested ${showId}, TMDB returned ${normalizedShowId}. Using TMDB ID for tracked episode.`,
			);
		}

		await this.catalogue.upsertShow(showData);
		await this.refreshCatalogue(normalizedShowId);

		// Match the ingester's owner-qualified identity. Import recovery fills
		// missing rows but must leave any already-indexed corrections intact.
		return this.prisma.trackedEpisode.upsert({
			where: { userDid_rkey: { userDid, rkey } },
			create: {
				uri,
				rkey,
				cid,
				userDid,
				showId: normalizedShowId,
				seasonNumber,
				episodeNumber,
				watchedDate: watchedAt ? dbDateOf(watchedAt) : null,
				status: "watched",
			},
			update: preserveExisting
				? {}
				: {
						uri,
						cid,
						showId: normalizedShowId,
						seasonNumber,
						episodeNumber,
						watchedDate: watchedAt ? dbDateOf(watchedAt) : null,
						status: "watched",
					},
			include: { show: true },
		});
	}

	async unmarkEpisodeWatched(
		userDid: string,
		session: ATSession,
		showId: string,
		mode: "latest" | "all" = "latest",
		seasonNumber?: number,
		episodeNumber?: number,
	) {
		const agent = createWatchAgent(session);
		const context = requestContext.getStore();
		const started = nowMs();
		const logOutcome = (targeted: number, confirmedAbsent: number) => {
			if (!context) return;
			this.logger.log(
				JSON.stringify({
					event: "watch_delete.pds_outcome",
					requestId: context.requestId,
					clientRequestId: context.clientRequestId,
					mode,
					scope:
						episodeNumber !== undefined
							? "episode"
							: seasonNumber !== undefined
								? "season"
								: "show",
					targeted,
					confirmedAbsent,
					unconfirmed: targeted - confirmedAbsent,
					elapsedMs: nowMs() - started,
				}),
			);
		};

		const where = {
			userDid,
			showId,
			...(seasonNumber !== undefined && { seasonNumber }),
			...(episodeNumber !== undefined && { episodeNumber }),
		};

		if (mode === "all") {
			// The rows name what to delete, so they must belong to this repository.
			if (session.did !== userDid)
				throw new Error("Watch removal owner does not match the session");
			const trackedEpisodes = await this.prisma.trackedEpisode.findMany({
				where,
				orderBy: watchDateOrderBy(),
			});

			let firstFailure: unknown;
			let confirmedAbsent = 0;
			const batchSize = EpisodeWatchService.PDS_BULK_BATCH_SIZE;
			for (let start = 0; start < trackedEpisodes.length; start += batchSize) {
				const { absent, failure } = await this.deleteEpisodeRecords(
					agent,
					session.did,
					trackedEpisodes
						.slice(start, start + batchSize)
						.map((tracked) => tracked.rkey),
				);
				firstFailure = isRateLimited(failure)
					? failure
					: (firstFailure ?? failure);
				confirmedAbsent += absent.length;
				await this.removeTrackedEpisodesAfterPdsDelete(userDid, absent);
				if (isRateLimited(failure)) break;
			}

			logOutcome(trackedEpisodes.length, confirmedAbsent);
			if (firstFailure)
				await withPdsWriteRateLimit(() => Promise.reject(firstFailure));

			return { showId, mode, deletedCount: trackedEpisodes.length };
		}

		const latestWatch = await this.prisma.trackedEpisode.findFirst({
			where,
			orderBy: watchDateOrderBy(),
		});
		if (!latestWatch) {
			logOutcome(0, 0);
			return { showId, mode };
		}

		try {
			await agent.com.atproto.repo.deleteRecord({
				repo: session.did,
				collection: COLLECTION,
				rkey: latestWatch.rkey,
			});
		} catch (error) {
			if (!isAtprotoRecordMissingError(error)) {
				logOutcome(1, 0);
				throw error;
			}
		}

		await this.removeTrackedEpisodesAfterPdsDelete(userDid, [latestWatch.rkey]);
		logOutcome(1, 1);
		return { showId, mode, rkey: latestWatch.rkey };
	}

	/**
	 * Delete one batch of Watch records and report which are confirmed absent.
	 * The PDS applies a batch whole or not at all, so one missing record rejects
	 * every delete in it, and a lost reply leaves the batch's outcome unknown.
	 * Neither says anything about a single Watch: a failed batch is split, down
	 * to single deletes, which are safe to repeat and decide each Watch alone.
	 * A rate limit does stop the removal: every further request would be refused
	 * too, and what is left keeps its row for the next attempt.
	 */
	private async deleteEpisodeRecords(
		agent: WatchAgent,
		repo: string,
		rkeys: string[],
	): Promise<{ absent: string[]; failure?: unknown }> {
		if (rkeys.length === 1) {
			try {
				await agent.com.atproto.repo.deleteRecord({
					repo,
					collection: COLLECTION,
					rkey: rkeys[0],
				});
			} catch (error) {
				if (!isAtprotoRecordMissingError(error)) {
					return { absent: [], failure: error };
				}
			}
			return { absent: rkeys };
		}

		try {
			await agent.com.atproto.repo.applyWrites({
				repo,
				writes: rkeys.map((rkey) => ({
					$type: "com.atproto.repo.applyWrites#delete" as const,
					collection: COLLECTION,
					rkey,
				})),
			});
			return { absent: rkeys };
		} catch (error) {
			if (isRateLimited(error)) return { absent: [], failure: error };
			// The upstream message can name records, so log only its status.
			const status = (error as { status?: number } | undefined)?.status;
			this.logger.warn(
				`Batch of ${rkeys.length} episode deletes failed (${status ?? "no response"}); retrying in smaller parts`,
			);
		}

		const retrySize = EpisodeWatchService.PDS_DELETE_RETRY_SIZE;
		const size = rkeys.length > retrySize ? retrySize : 1;
		const absent: string[] = [];
		let failure: unknown;
		for (let start = 0; start < rkeys.length; start += size) {
			const part = await this.deleteEpisodeRecords(
				agent,
				repo,
				rkeys.slice(start, start + size),
			);
			absent.push(...part.absent);
			failure ??= part.failure;
			// Report the rate limit, also after another failure: it is why we stop.
			if (isRateLimited(part.failure)) return { absent, failure: part.failure };
		}
		return { absent, failure };
	}

	private async removeTrackedEpisodesAfterPdsDelete(
		userDid: string,
		rkeys: string[],
	): Promise<void> {
		if (rkeys.length === 0) return;
		try {
			await this.prisma.trackedEpisode.deleteMany({
				where: { userDid, rkey: { in: rkeys } },
			});
		} catch (error) {
			this.logger.warn(
				{ err: error instanceof Error ? error.message : String(error) },
				"Failed to optimistically remove tracked episodes; firehose will catch it",
			);
		}
	}

	async removeTrackedEpisodeById(
		userDid: string,
		session: ATSession,
		trackedEpisodeId: string,
	) {
		const trackedEpisode = await this.prisma.trackedEpisode.findFirst({
			where: {
				id: trackedEpisodeId,
				userDid,
			},
		});

		// Already gone (double tap, stale list, or the ingester removed it
		// first): the user's intent is met, so succeed without a write.
		if (!trackedEpisode) return;

		const agent = createWatchAgent(session);
		await agent.com.atproto.repo.deleteRecord({
			repo: userDid,
			collection: COLLECTION,
			rkey: trackedEpisode.rkey,
		});

		// deleteMany, not delete: the ingester may remove the row from the
		// firehose between the PDS delete and this one.
		await this.prisma.trackedEpisode.deleteMany({
			where: {
				id: trackedEpisodeId,
			},
		});
	}

	// Write episode records to the PDS in batches via applyWrites. Best-effort:
	// stops at the first failed batch (e.g. a 429 rate limit) and returns
	// whatever succeeded so far — no reserve, no retry. A bulk-mark is the
	// user's own interactive write, so it ignores the import write-reserve and
	// cannot pause synchronously (see ADR-0009).
	private async bulkPutEpisodes(
		session: ATSession,
		records: Array<{
			rkey: string;
			record: EpisodeRecord;
			seasonNumber: number;
			episodeNumber: number;
		}>,
	) {
		const agent = createWatchAgent(session);
		const written: WrittenEpisode[] = [];

		for (
			let start = 0;
			start < records.length;
			start += EpisodeWatchService.PDS_BULK_BATCH_SIZE
		) {
			const batch = records.slice(
				start,
				start + EpisodeWatchService.PDS_BULK_BATCH_SIZE,
			);
			try {
				const response = await agent.com.atproto.repo.applyWrites({
					repo: session.did,
					writes: batch.map((w) => ({
						$type: "com.atproto.repo.applyWrites#create" as const,
						collection: COLLECTION,
						rkey: w.rkey,
						value: w.record as unknown as Record<string, unknown>,
					})),
					validate: false,
				});
				batch.forEach((w, i) => {
					const result = response.data.results?.[i] as
						| { uri?: string; cid?: string }
						| undefined;
					written.push({
						uri: result?.uri ?? `at://${session.did}/${COLLECTION}/${w.rkey}`,
						cid: result?.cid ?? "",
						rkey: w.rkey,
						seasonNumber: w.seasonNumber,
						episodeNumber: w.episodeNumber,
					});
				});
			} catch (err: unknown) {
				this.logger.warn(
					`Bulk episode applyWrites stopped at batch starting ${start} (${written.length}/${records.length} written): ${err instanceof Error ? err.message : String(err)}`,
				);
				break;
			}
		}

		return written;
	}

	// Index the episodes that landed on the PDS in one INSERT. skipDuplicates
	// absorbs the firehose-double-write race (same rkey). Returns the count of
	// episodes now logged — written.length, since a skipped duplicate was
	// already logged and still counts as watched.
	//
	// The ingester upserts the same rows one by one as the records come back
	// through Tab, so this INSERT can lose a deadlock (P2034) against it. The
	// PDS writes already succeeded and skipDuplicates makes a retry idempotent,
	// so retry instead of failing the whole request.
	private async indexWrittenEpisodes(
		userDid: string,
		showId: string,
		watchedAt: string | undefined,
		written: WrittenEpisode[],
	) {
		if (written.length === 0) return 0;
		const data = written.map((w) => ({
			uri: w.uri,
			rkey: w.rkey,
			cid: w.cid,
			userDid,
			showId,
			seasonNumber: w.seasonNumber,
			episodeNumber: w.episodeNumber,
			watchedDate: watchedAt ? dbDateOf(watchedAt) : null,
			status: "watched",
		}));
		for (let attempt = 1; ; attempt++) {
			try {
				await this.prisma.trackedEpisode.createMany({
					data,
					skipDuplicates: true,
				});
				return written.length;
			} catch (err) {
				const deadlocked =
					err instanceof Prisma.PrismaClientKnownRequestError &&
					err.code === "P2034";
				if (
					!deadlocked ||
					attempt >= EpisodeWatchService.INDEX_DEADLOCK_ATTEMPTS
				) {
					throw err;
				}
				this.logger.warn(
					`Bulk episode index deadlocked for show ${showId} (attempt ${attempt}), retrying`,
				);
			}
		}
	}

	async markSeasonWatched(
		userDid: string,
		session: ATSession,
		showId: string,
		seasonNumber: number,
		customWatchedAt?: string | null,
	) {
		const season = await this.showsTmdb.getSeasonDetails(showId, seasonNumber);
		const watched = await this.prisma.trackedEpisode.findMany({
			where: { userDid, showId, seasonNumber },
			select: { episodeNumber: true },
		});
		const watchedNumbers = new Set(watched.map((entry) => entry.episodeNumber));
		const episodes = eligibleEpisodes(season).filter(
			(episode) => !watchedNumbers.has(episode.episode_number),
		);
		const requested = episodes.length;

		if (requested === 0) {
			return { count: 0, requested: 0 };
		}

		const watchedAt = resolveWatchedAt(customWatchedAt);
		const records = episodes.map((episode) => ({
			...buildEpisodeWatchRecord(
				showId,
				seasonNumber,
				episode.episode_number,
				watchedAt ?? null,
			),
			seasonNumber,
			episodeNumber: episode.episode_number,
		}));

		const written = await this.bulkPutEpisodes(session, records);

		const showData = await this.showsTmdb.getShowDetails(showId);
		if (!showData || !showData.id) {
			throw new Error(
				`Failed to fetch show details for showId ${showId}: invalid response from TMDB`,
			);
		}
		const normalizedShowId = showData.id.toString();

		await this.catalogue.upsertShow(showData);
		await this.refreshCatalogue(normalizedShowId);

		const count = await this.indexWrittenEpisodes(
			userDid,
			normalizedShowId,
			watchedAt,
			written,
		);

		return { count, requested };
	}

	async markShowWatched(
		userDid: string,
		session: ATSession,
		showId: string,
		customWatchedAt?: string | null,
	) {
		const show = await this.showsTmdb.getShowDetails(showId);
		if (!show || !show.id) {
			throw new Error(
				`Failed to fetch show details for showId ${showId}: invalid response from TMDB`,
			);
		}
		const numberOfSeasons = show.number_of_seasons || 1;

		const watchedAt = resolveWatchedAt(customWatchedAt);

		// Fetch every season's episode list in parallel — sequential fetches
		// were a serial bottleneck before any PDS write. Seasons number in the
		// tens at most (episodes can run into the hundreds), so no cap needed.
		const seasonNums = Array.from({ length: numberOfSeasons }, (_, i) => i + 1);
		const seasons = await Promise.all(
			seasonNums.map((seasonNum) =>
				this.showsTmdb.getSeasonDetails(showId, seasonNum).catch((err) => {
					this.logger.warn(
						`Failed to fetch season ${seasonNum} for show ${showId}: ${err instanceof Error ? err.message : String(err)}`,
					);
					return null;
				}),
			),
		);

		const existing = await this.prisma.trackedEpisode.findMany({
			where: { userDid, showId },
			select: { seasonNumber: true, episodeNumber: true },
		});
		const watched = new Set(
			existing.map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`),
		);
		const records = seasons.flatMap((season, idx) => {
			const seasonNumber = seasonNums[idx];
			if (!season) return [];
			return eligibleEpisodes(season)
				.filter(
					(episode) =>
						!watched.has(`${seasonNumber}:${episode.episode_number}`),
				)
				.map((episode) => ({
					...buildEpisodeWatchRecord(
						showId,
						seasonNumber,
						episode.episode_number,
						watchedAt ?? null,
					),
					seasonNumber,
					episodeNumber: episode.episode_number,
				}));
		});

		const requested = records.length;
		if (requested === 0) {
			return { count: 0, requested: 0 };
		}

		const written = await this.bulkPutEpisodes(session, records);

		// Reuse the show details already fetched at the top of this method
		// instead of issuing a second identical getShowDetails call.
		const normalizedShowId = show.id.toString();

		await this.catalogue.upsertShow(show);
		await this.refreshCatalogue(normalizedShowId);

		const count = await this.indexWrittenEpisodes(
			userDid,
			normalizedShowId,
			watchedAt,
			written,
		);

		return { count, requested };
	}
}
