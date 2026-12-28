import {
	ConflictException,
	ServiceUnavailableException,
	ForbiddenException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
} from "@nestjs/common";
import {
	captureProductEvent,
	isProductAnalyticsEnabled,
} from "../analytics/capture";
import { BackendEnv } from "../config/env.schema";
import { AUTH_SERVICE } from "../auth/auth.tokens";
import type { AuthService } from "../auth/auth.service";
import { includesWatchSpaceGrant } from "../auth/oauth-scopes";
import { PrismaService } from "../prisma/prisma.service";
import type { Prisma } from "../generated/client";
import { MoviesService } from "../movies/movies.service";
import { ShowsService } from "../shows/shows.service";
import { main as movieSchema } from "../lexicons/xyz/opnshelf/movie";
import { main as episodeSchema } from "../lexicons/xyz/opnshelf/episode";
import { WatchAccountBusyError } from "./watch-account-lock";
import { WatchPrivacyCoordinator } from "./watch-privacy-coordinator";
import {
	WatchMigrationPds,
	WatchMigrationPdsError,
} from "./watch-migration-pds";
import { nextWatchSync } from "./next-sync";
import { requireWatchSession } from "./watch-operation";
import { PrismaWatchMigrationJournal } from "./watch-migration-journal";
import {
	WATCH_COLLECTIONS,
	WatchMigrationConflict,
	moveWatchToPrivate,
	moveWatchToPublic,
	type WatchVisibility,
} from "./watch-record-migration";
import { dbDateOf, dbNow } from "../common/time";

type Snapshot = Awaited<ReturnType<WatchMigrationPds["list"]>>["records"];

function busy(error: unknown) {
	return (
		error instanceof ConflictException ||
		error instanceof ServiceUnavailableException
	);
}

@Injectable()
export class WatchPrivacyService {
	private readonly logger = new Logger(WatchPrivacyService.name);
	constructor(
		private readonly prisma: PrismaService,
		private readonly coordinator: WatchPrivacyCoordinator,
		@Inject(AUTH_SERVICE) private readonly auth: Pick<AuthService, "restore">,
		private readonly movies: MoviesService,
		private readonly shows: ShowsService,
		private readonly config: BackendEnv,
	) {}

	async status(did: string, session: unknown) {
		const user = await this.prisma.user.findUnique({
			where: { did },
			select: {
				watchVisibility: true,
				watchSyncedAt: true,
				watchSyncError: true,
				watchPrivacyMigration: { include: { job: true } },
			},
		});
		if (!user) throw new NotFoundException("Account not found");
		const connected = includesWatchSpaceGrant(
			(await requireWatchSession(session).getTokenInfo()).scope,
			undefined,
			did,
		);
		const migration = user.watchPrivacyMigration;
		return {
			visibility: user.watchVisibility,
			connected,
			lastSyncedAt: user.watchSyncedAt?.toISOString() ?? null,
			syncError: user.watchSyncError,
			migration: migration
				? {
						id: migration.jobId,
						target: migration.targetVisibility,
						status: migration.job.status,
						copied: await this.prisma.watchPrivacyCopy.count({
							where: { jobId: migration.jobId },
						}),
						total:
							migration.job.data &&
							typeof migration.job.data === "object" &&
							!Array.isArray(migration.job.data) &&
							typeof migration.job.data.totalRecords === "number"
								? migration.job.data.totalRecords
								: null,
						error: migration.job.lastError,
					}
				: null,
		};
	}
	async start(
		did: string,
		session: unknown,
		target: WatchVisibility,
		confirmed: boolean,
	) {
		const current = await this.prisma.user.findUniqueOrThrow({
			where: { did },
			select: { watchVisibility: true, watchPrivacyMigration: true },
		});
		if (!current.watchPrivacyMigration && current.watchVisibility === target)
			return this.status(did, session);
		const watchSession = requireWatchSession(session);
		if (
			!includesWatchSpaceGrant(
				(await watchSession.getTokenInfo()).scope,
				undefined,
				did,
			)
		)
			throw new ForbiddenException(
				"Authorize Private data access before changing privacy.",
			);
		const pds = new WatchMigrationPds(did, watchSession);
		// Space creation belongs to the accepted job, after local policy checks.
		try {
			await pds.assertExistingPrivate();
		} catch (error) {
			if (
				!(
					target === "private" &&
					error instanceof WatchMigrationPdsError &&
					error.code === "SpaceNotFound"
				)
			)
				throw error;
		}
		const totalRecords = (
			await this.snapshot(pds, target === "private" ? "public" : "private")
		).length;
		await this.coordinator.start(did, target, confirmed, totalRecords);
		return this.status(did, session);
	}
	async retry(did: string, session: unknown) {
		const migration = await this.prisma.watchPrivacyMigration.findUnique({
			where: { userDid: did },
		});
		if (!migration) throw new NotFoundException("Privacy change not found");
		await this.coordinator.retry(did, migration.jobId);
		return this.status(did, session);
	}
	async sync(did: string, session: unknown) {
		await this.coordinator.readThenWrite(
			did,
			async (visibility, signal, withWrite) => {
				const before = await withWrite(() => this.localWatchFingerprint(did));
				const pds = new WatchMigrationPds(
					did,
					requireWatchSession(session),
					signal,
				);
				if (visibility === "private") await pds.assertExistingPrivate();
				const records = await this.snapshot(pds, visibility);
				if (visibility === "private") await pds.assertExistingPrivate();
				// Catalogue requests can be slow too. Warm missing media before taking
				// the write mutex, so indexing below only touches the local projection.
				const changed = await this.prepareChangedWatches(
					records,
					before,
					signal,
				);
				await withWrite(async () => {
					const current = await this.localWatchFingerprint(did);
					// Our own final mutex acquisition advances the counter once. Any
					// other acquisition invalidates the snapshot, even after deletion.
					if (
						current.generation !== before.generation + 1n ||
						current.fingerprint !== before.fingerprint
					)
						throw new WatchAccountBusyError();
					signal.throwIfAborted();
					// Both guards above cover the rows used to select changes. Reconcile
					// against the full repository so unchanged Watches survive.
					await this.index(did, changed, signal);
					signal.throwIfAborted();
					await this.prisma.$transaction((tx) =>
						this.reconcile(tx, did, records),
					);
				});
			},
		);
		return this.status(did, session);
	}

	private async localWatchFingerprint(did: string) {
		const where = { userDid: did };
		const select = {
			rkey: true,
			cid: true,
			uri: true,
			updatedAt: true,
		} as const;
		const orderBy = { rkey: "asc" } as const;
		const [owner, movies, episodes] = await Promise.all([
			this.prisma.user.findUniqueOrThrow({
				where: { did },
				select: { watchWriteGeneration: true },
			}),
			this.prisma.trackedMovie.findMany({ where, select, orderBy }),
			this.prisma.trackedEpisode.findMany({ where, select, orderBy }),
		]);
		return {
			movies,
			episodes,
			generation: owner.watchWriteGeneration,
			fingerprint: JSON.stringify([movies, episodes]),
		};
	}

	private async prepareChangedWatches(
		records: Snapshot,
		before: Awaited<ReturnType<WatchPrivacyService["localWatchFingerprint"]>>,
		signal: AbortSignal,
	) {
		const movies = new Map(before.movies.map((row) => [row.rkey, row]));
		const episodes = new Map(before.episodes.map((row) => [row.rkey, row]));
		const changed: Snapshot = [];
		const preparedMovies = new Set<string>();
		const preparedShows = new Set<string>();
		for (const record of records) {
			signal.throwIfAborted();
			if (record.collection === "xyz.opnshelf.movie") {
				const { movieId } = movieSchema.parse(record.value);
				const existing = movies.get(record.rkey);
				if (existing?.cid === record.cid && existing.uri === record.uri)
					continue;
				changed.push(record);
				if (preparedMovies.has(movieId)) continue;
				preparedMovies.add(movieId);
				if (
					!(await this.prisma.movie.findUnique({
						where: { movieId },
						select: { movieId: true },
					}))
				) {
					const movie = await this.movies.getMovieDetails(movieId);
					if (movie.id?.toString() !== movieId)
						throw new Error("Invalid movie catalogue response");
					await this.movies.upsertMovie(movie);
				}
			} else {
				const { showId } = episodeSchema.parse(record.value);
				const existing = episodes.get(record.rkey);
				if (existing?.cid === record.cid && existing.uri === record.uri)
					continue;
				changed.push(record);
				if (preparedShows.has(showId)) continue;
				preparedShows.add(showId);
				if (
					!(await this.prisma.show.findUnique({
						where: { showId },
						select: { showId: true },
					}))
				) {
					const show = await this.shows.getShowDetails(showId);
					if (show.id?.toString() !== showId)
						throw new Error("Invalid Show catalogue response");
					await this.shows.upsertShow(show);
				}
			}
		}
		return changed;
	}

	/** One account per tick, with small record batches and durable retry state. */
	async tick() {
		const migration = await this.prisma.watchPrivacyMigration.findFirst({
			where: { job: { status: { in: ["queued", "running"] } } },
			orderBy: { job: { updatedAt: "asc" } },
		});
		if (migration) {
			try {
				await this.runMigration(migration);
			} catch (error) {
				// The job keeps the outcome. Another account's sync still gets its turn.
				this.warnUnlessBusy("Watch privacy change stopped", error);
			}
		}
		await this.syncNext();
	}
	async runMigration(migration: { userDid: string; jobId: string }) {
		try {
			await this.migrate(migration);
		} catch (error) {
			if (isProductAnalyticsEnabled(this.config)) {
				const job = await this.prisma.backgroundJob
					.findUnique({
						where: { id: migration.jobId },
						select: { status: true },
					})
					.catch(() => null);
				// A busy account leaves the job waiting, which is no failure.
				if (job?.status === "failed")
					captureProductEvent(
						this.config,
						migration.userDid,
						"data_visibility_change_failed",
						{
							category: "watches",
							reason:
								error instanceof WatchMigrationConflict ? "conflict" : "error",
						},
					);
			}
			throw error;
		}
	}
	private async migrate(migration: { userDid: string; jobId: string }) {
		const did = migration.userDid;
		let ready = false;
		await this.coordinator.batch(
			did,
			migration.jobId,
			async (target, signal) => {
				const pds = new WatchMigrationPds(
					did,
					requireWatchSession(await this.auth.restore(did)),
					signal,
				);
				if (target === "private") await pds.assertPrivate();
				else {
					await pds.assertExistingPrivate();
				}
				const job = await this.prisma.backgroundJob.findUniqueOrThrow({
					where: { id: migration.jobId },
				});
				const data =
					job.data && typeof job.data === "object" && !Array.isArray(job.data)
						? job.data
						: {};
				if (typeof data.totalRecords !== "number") {
					const sources = await this.snapshot(
						pds,
						target === "private" ? "public" : "private",
					);
					const copies = await this.prisma.watchPrivacyCopy.findMany({
						where: { jobId: migration.jobId },
					});
					const totalRecords = new Set(
						[...sources, ...copies].map(
							(record) => `${record.collection}/${record.rkey}`,
						),
					).size;
					await this.prisma.backgroundJob.update({
						where: { id: migration.jobId },
						data: { data: { ...data, totalRecords } },
					});
				}
				const journal = new PrismaWatchMigrationJournal(
					this.prisma,
					migration.jobId,
					did,
					target,
				);
				for (const collection of WATCH_COLLECTIONS) {
					// Always re-list the first page: deleting sources invalidates offset cursors.
					const page = await pds.list(
						collection,
						target === "public",
						undefined,
						5,
					);
					if (page.records.length) {
						for (const record of page.records) {
							// Prepare the owner projection before source deletion. It remains
							// hidden and immutable to interactive callers until verification.
							await this.index(
								did,
								[
									{
										...record,
										uri:
											target === "private"
												? `${pds.space}/${did}/${record.collection}/${record.rkey}`
												: `at://${did}/${record.collection}/${record.rkey}`,
									},
								],
								signal,
							);
							if (target === "private")
								await moveWatchToPrivate(record, pds, journal);
							else await moveWatchToPublic(record, pds, journal);
						}
						return;
					}
				}
				ready = true;
			},
		);
		if (ready) {
			let verifiedRecords: Snapshot = [];
			let visibility: WatchVisibility | null = null;
			try {
				await this.coordinator.finish(
					did,
					migration.jobId,
					async (tx) => this.reconcile(tx, did, verifiedRecords),
					async (target, signal) => {
						visibility = target;
						const pds = new WatchMigrationPds(
							did,
							requireWatchSession(await this.auth.restore(did)),
							signal,
						);
						await pds.assertExistingPrivate();
						const records = await this.snapshot(pds, target);
						const receipts = await this.prisma.watchPrivacyCopy.findMany({
							where: { jobId: migration.jobId },
						});
						const cids = new Map(
							records.map((record) => [
								`${record.collection}/${record.rkey}`,
								record.cid,
							]),
						);
						for (const receipt of receipts)
							if (
								cids.get(`${receipt.collection}/${receipt.rkey}`) !==
								receipt.cid
							)
								throw new WatchMigrationConflict();
						// Populate catalogue and projections while the account remains hidden.
						await this.index(did, records, signal);
						// Verify complete destination again after metadata requests and before
						// discarding the journal. Other apps can change either repository.
						const checked = await this.snapshot(pds, target);
						if (
							checked.length !== records.length ||
							checked.some(
								(record) =>
									cids.get(`${record.collection}/${record.rkey}`) !==
									record.cid,
							)
						)
							throw new WatchMigrationConflict();
						for (const collection of WATCH_COLLECTIONS)
							if (
								(await pds.list(collection, target === "public", undefined, 1))
									.records.length
							)
								throw new WatchMigrationConflict();
						await pds.assertExistingPrivate();
						verifiedRecords = records;
					},
				);
				captureProductEvent(
					this.config,
					did,
					"data_visibility_change_completed",
					{ category: "watches", visibility },
				);
			} catch (error) {
				if (!busy(error))
					await this.prisma.backgroundJob.updateMany({
						where: { id: migration.jobId, status: "queued" },
						data: {
							status: "failed",
							lastError:
								error instanceof WatchMigrationConflict
									? "Watch records changed in another app. Resolve the conflicting records, then resume this privacy change. Recovery copies were retained."
									: "Verification stopped safely. Reconnect and retry; recovery copies were retained.",
						},
					});
				throw error;
			}
		}
	}
	private warnUnlessBusy(what: string, error: unknown) {
		if (!busy(error))
			this.logger.warn(
				`${what}: ${error instanceof Error ? error.message : String(error)}`,
			);
	}
	private async syncNext() {
		const owner = await nextWatchSync(this.prisma);
		if (!owner) return;
		try {
			await this.sync(owner.did, await this.auth.restore(owner.did));
		} catch (error) {
			await this.prisma.user.updateMany({
				where: { did: owner.did },
				data: {
					watchSyncAttemptedAt: dbNow(),
					...(busy(error)
						? {}
						: {
								watchSyncError:
									"Watch sync paused. Authorize Private data access and retry.",
							}),
				},
			});
			// The account keeps the outcome. Throwing would skip the other jobs.
			this.warnUnlessBusy("Watch sync paused", error);
		}
	}
	private async snapshot(
		pds: WatchMigrationPds,
		visibility: WatchVisibility,
	): Promise<Snapshot> {
		const records: Snapshot = [];
		for (const collection of WATCH_COLLECTIONS) {
			let cursor: string | undefined;
			const seen = new Set<string>();
			do {
				const page = await pds.list(
					collection,
					visibility === "private",
					cursor,
				);
				records.push(...page.records);
				cursor = page.cursor;
				if (cursor && seen.has(cursor))
					throw new Error("PDS repeated a Watch cursor");
				if (cursor) seen.add(cursor);
			} while (cursor);
		}
		if (
			new Set(records.map((r) => `${r.collection}/${r.rkey}`)).size !==
			records.length
		)
			throw new Error("PDS returned duplicate Watches");
		return records;
	}
	private async index(did: string, records: Snapshot, signal: AbortSignal) {
		for (const record of records) {
			signal.throwIfAborted();
			if (record.collection === "xyz.opnshelf.movie") {
				const value = movieSchema.parse(record.value);
				const existing = await this.prisma.trackedMovie.findUnique({
					where: { userDid_rkey: { userDid: did, rkey: record.rkey } },
					select: { cid: true, uri: true },
				});
				if (existing?.cid === record.cid && existing.uri === record.uri)
					continue;
				const data = {
					uri: record.uri,
					cid: record.cid,
					movieId: value.movieId,
					watchedDate: value.watchedAt ? dbDateOf(value.watchedAt) : null,
					status: "watched",
				};
				if (
					await this.prisma.movie.findUnique({
						where: { movieId: value.movieId },
						select: { movieId: true },
					})
				) {
					await this.prisma.trackedMovie.upsert({
						where: { userDid_rkey: { userDid: did, rkey: record.rkey } },
						create: { ...data, userDid: did, rkey: record.rkey },
						update: data,
					});
				} else
					await this.movies.indexTrackedMovie(
						record.uri,
						record.cid,
						record.rkey,
						did,
						value.movieId,
						value.watchedAt,
					);
			} else {
				const value = episodeSchema.parse(record.value);
				const existing = await this.prisma.trackedEpisode.findUnique({
					where: { userDid_rkey: { userDid: did, rkey: record.rkey } },
					select: { cid: true, uri: true },
				});
				if (existing?.cid === record.cid && existing.uri === record.uri)
					continue;
				const data = {
					uri: record.uri,
					cid: record.cid,
					showId: value.showId,
					seasonNumber: value.seasonNumber,
					episodeNumber: value.episodeNumber,
					watchedDate: value.watchedAt ? dbDateOf(value.watchedAt) : null,
					status: "watched",
				};
				if (
					await this.prisma.show.findUnique({
						where: { showId: value.showId },
						select: { showId: true },
					})
				) {
					await this.prisma.trackedEpisode.upsert({
						where: { userDid_rkey: { userDid: did, rkey: record.rkey } },
						create: { ...data, userDid: did, rkey: record.rkey },
						update: data,
					});
				} else
					await this.shows.indexTrackedEpisode(
						record.uri,
						record.cid,
						record.rkey,
						did,
						value.showId,
						value.seasonNumber,
						value.episodeNumber,
						value.watchedAt,
					);
			}
		}
	}
	private async reconcile(
		tx: Prisma.TransactionClient,
		did: string,
		records: Snapshot,
	) {
		await tx.trackedMovie.deleteMany({
			where: {
				userDid: did,
				rkey: {
					notIn: records
						.filter((r) => r.collection === "xyz.opnshelf.movie")
						.map((r) => r.rkey),
				},
			},
		});
		await tx.trackedEpisode.deleteMany({
			where: {
				userDid: did,
				rkey: {
					notIn: records
						.filter((r) => r.collection === "xyz.opnshelf.episode")
						.map((r) => r.rkey),
				},
			},
		});
		await tx.user.update({
			where: { did },
			data: {
				watchSyncedAt: dbNow(),
				watchSyncAttemptedAt: dbNow(),
				watchSyncError: null,
			},
		});
	}
}
