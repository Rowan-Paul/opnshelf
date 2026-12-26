import { captureProductEvent } from "../analytics/capture";
import { unsubscribeUrl } from "./notification-unsubscribe";
import { buildWatchRecap } from "./watch-recap";
import {
	collectionItems,
	notificationEmail,
	releaseTeaser,
} from "./notification-content";
import type {
	NotificationCollectionItemDto,
	WatchRecapDto,
} from "./notifications.dto";
import {
	FIRST_WATCH_BODY,
	FIRST_WATCH_CATEGORY,
	FIRST_WATCH_DELAY_MS,
	FIRST_WATCH_EVENT_KEY,
	FIRST_WATCH_TITLE,
	firstWatchEligibility,
	firstWatchEmail,
	firstWatchSuggestions,
} from "./first-watch-email";
import { sendPushNotification } from "./send-push";
import {
	RATE_LIMIT_PENDING,
	RATE_LIMIT_SENDING,
	SYNC_RATE_LIMIT_ERROR,
	syncErrorConnectionId,
	isSyncRateLimitNotification,
	syncErrorNotification,
	syncErrorSelect,
	syncErrorWhere,
} from "./sync-error-notification";
import {
	Injectable,
	Logger,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { BackendEnv } from "../config/env.schema";
import { DiscoverService } from "../discover/discover.service";
import { mediaPath } from "./notification-media-path";
import { EmailNotSentError, EmailService } from "../email/email.service";
import { MoviesTmdbService } from "../movies/movies-tmdb.service";
import { PrismaService } from "../prisma/prisma.service";
import { ShowsTmdbService } from "../shows/shows-tmdb.service";
import { runInBackground } from "../tmdb/tmdb-pacer";
import {
	dbDate,
	dbDateFromMs,
	dbDateFromNow,
	dbDateOf,
	dbNow,
	instantOf,
} from "../common/time";

const HOUR_MS = 3_600_000;
const MAX_ATTEMPTS = 5;
type Event = {
	key: string;
	title: string;
	body: string;
	path?: string;
	collectionId?: string;
	collection?: {
		heading: string;
		periodStart: string;
		periodEnd: string;
		items: NotificationCollectionItemDto[];
		recap?: WatchRecapDto;
	};
};
type Category = "NewReleases" | "WatchlistReleases" | "NewSeasons" | "Stats";

/** Settings accept any string; an unknown zone falls back to UTC. */
function localNow(now: Date, timezone: string): Temporal.ZonedDateTime {
	const instant = instantOf(now);
	try {
		return instant.toZonedDateTimeISO(timezone);
	} catch {
		return instant.toZonedDateTimeISO("UTC");
	}
}

/** Prisma takes a `Date`; this is where a local wall-clock time becomes one. */
function toDate(
	day: Temporal.PlainDate,
	timeZone: string,
	hour?: number,
): Date {
	// Without a time this is the start of the day, which DST can move off 00:00.
	const plainTime =
		hour === undefined ? undefined : Temporal.PlainTime.from({ hour });
	return dbDate(day.toZonedDateTime({ timeZone, plainTime }));
}

const MONDAY = 1;
const FRIDAY = 5;

@Injectable()
export class NotificationWorkerService
	implements OnModuleInit, OnModuleDestroy
{
	private readonly logger = new Logger(NotificationWorkerService.name);
	private timer: NodeJS.Timeout | null = null;
	private busy = false;
	private schedulesReconciled = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly email: EmailService,
		private readonly config: BackendEnv,
		private readonly movies: MoviesTmdbService,
		private readonly shows: ShowsTmdbService,
		private readonly discover: DiscoverService,
	) {}

	onModuleInit(): void {
		const tick = () => void runInBackground(() => this.tick());
		this.timer = setInterval(tick, 5 * 60_000);
		tick();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
	}

	private async tick(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			if (!this.schedulesReconciled) {
				// nextQueueAt caches the previous process's scheduling rules. A
				// deployment can introduce an earlier slot (e.g. Friday evening).
				// Recheck future schedules once on startup; existing event keys
				// preserve deliveries already queued or sent. Failed resets retry.
				const now = dbNow();
				await this.prisma.notificationSettings.updateMany({
					where: { nextQueueAt: { gt: now } },
					data: { nextQueueAt: now },
				});
				this.schedulesReconciled = true;
			}
			// Deliver sync warnings before the slower catalog refresh.
			await this.queueRateLimitWarnings();
			await this.queueSyncErrors();
			await this.deliverPending();
			await this.refreshRelevantCatalog();
			await this.queueDueEvents(dbNow());
			await this.queueFirstWatchEmails();
			await this.deliverPending();
		} catch (error) {
			this.logger.error(
				`Notification worker failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			this.busy = false;
		}
	}

	/** One email per User, a day after we first have their verified address. */
	async queueFirstWatchEmails(): Promise<void> {
		const eligible = firstWatchEligibility(this.config);
		if (!eligible) return;
		const rows = await this.prisma.notificationSettings.findMany({
			where: {
				AND: [
					eligible,
					{ emailVerifiedAt: { lte: dbDateFromNow(-FIRST_WATCH_DELAY_MS) } },
					{
						user: {
							notificationDeliveries: {
								none: { eventKey: FIRST_WATCH_EVENT_KEY },
							},
						},
					},
				],
			},
			select: { userDid: true },
			orderBy: { userDid: "asc" },
			take: 100,
		});
		if (!rows.length) return;
		await this.prisma.notificationDelivery.createMany({
			data: rows.map(({ userDid }) => ({
				userDid,
				channel: "email",
				category: FIRST_WATCH_CATEGORY,
				eventKey: FIRST_WATCH_EVENT_KEY,
				title: FIRST_WATCH_TITLE,
				body: FIRST_WATCH_BODY,
			})),
			skipDuplicates: true,
		});
	}

	/** Independent of digest schedules: an unhealthy integration needs attention now. */
	async queueSyncErrors(): Promise<void> {
		const PAGE_SIZE = 100;
		let cursor: string | undefined;
		do {
			const connections = await this.prisma.integrationConnection.findMany({
				where: syncErrorWhere,
				select: syncErrorSelect,
				orderBy: { id: "asc" },
				take: PAGE_SIZE,
				...(cursor && { skip: 1, cursor: { id: cursor } }),
			});
			const warnings = connections.flatMap((connection) => {
				const event = syncErrorNotification(connection);
				return event && !isSyncRateLimitNotification(event.key)
					? [{ userDid: connection.userDid, event }]
					: [];
			});
			if (warnings.length) {
				const devices = await this.prisma.pushDevice.findMany({
					where: {
						userDid: {
							in: [...new Set(warnings.map((warning) => warning.userDid))],
						},
						user: { notificationSettings: { is: { pushSyncErrors: true } } },
					},
					select: { userDid: true, token: true },
				});
				const tokens = new Map<string, string[]>();
				for (const device of devices) {
					const group = tokens.get(device.userDid);
					if (group) group.push(device.token);
					else tokens.set(device.userDid, [device.token]);
				}
				for (const { userDid, event } of warnings)
					for (const token of tokens.get(userDid) ?? [])
						await this.enqueue(userDid, `push:${token}`, "SyncErrors", event);
			}
			cursor =
				connections.length === PAGE_SIZE ? connections.at(-1)?.id : undefined;
		} while (cursor);
	}

	/** Drain saved episodes even when the provider has already recovered. */
	async queueRateLimitWarnings(): Promise<void> {
		const PAGE_SIZE = 100;
		let cursor: string | undefined;
		do {
			const connections = await this.prisma.integrationConnection.findMany({
				where: {
					status: "active",
					pendingRateLimitWarnings: { isEmpty: false },
				},
				select: { ...syncErrorSelect, pendingRateLimitWarnings: true },
				orderBy: { id: "asc" },
				take: PAGE_SIZE,
				...(cursor && { skip: 1, cursor: { id: cursor } }),
			});
			for (const connection of connections) {
				try {
					await this.prisma.$transaction(async (tx) => {
						// Claim these exact episodes. The connection row serializes this
						// with a new 429 or disconnect; a failed enqueue rolls back the claim.
						const claimed = await tx.integrationConnection.updateMany({
							where: {
								id: connection.id,
								status: "active",
								pendingRateLimitWarnings: {
									equals: connection.pendingRateLimitWarnings,
								},
							},
							data: { pendingRateLimitWarnings: [] },
						});
						if (!claimed.count) return;
						const devices = await tx.pushDevice.findMany({
							where: {
								userDid: connection.userDid,
								user: {
									notificationSettings: { is: { pushSyncErrors: true } },
								},
							},
							select: { token: true },
						});
						for (const failingSince of connection.pendingRateLimitWarnings) {
							const event = syncErrorNotification({
								...connection,
								failingSince,
								lastError: SYNC_RATE_LIMIT_ERROR,
							});
							if (!event) continue;
							for (const { token } of devices) {
								const delivery = {
									userDid: connection.userDid,
									channel: `push:${token}`,
									eventKey: event.key,
								};
								await tx.notificationDelivery.upsert({
									where: { userDid_channel_eventKey: delivery },
									create: {
										...delivery,
										status: RATE_LIMIT_PENDING,
										category: "SyncErrors",
										title: event.title,
										body: event.body,
										url: event.path,
									},
									update: {},
								});
							}
						}
					});
				} catch {
					this.logger.warn(
						"Could not queue a rate-limit warning; it remains pending.",
					);
				}
			}
			cursor =
				connections.length === PAGE_SIZE ? connections.at(-1)?.id : undefined;
		} while (cursor);
	}

	/** Refresh watchlist dates and followed-show season summaries from TMDB. */
	private async refreshRelevantCatalog(): Promise<void> {
		const stale = dbDateFromNow(-(24 * HOUR_MS));
		const [movies, shows] = await Promise.all([
			this.prisma.movie.findMany({
				where: {
					updatedAt: { lt: stale },
					listItems: { some: { list: { slug: "watchlist" } } },
				},
				orderBy: { updatedAt: "asc" },
				take: 25,
			}),
			this.prisma.show.findMany({
				where: {
					updatedAt: { lt: stale },
					OR: [
						{ listItems: { some: { list: { slug: "watchlist" } } } },
						{ trackedBy: { some: {} } },
					],
				},
				orderBy: { updatedAt: "asc" },
				take: 25,
			}),
		]);
		for (const movie of movies) {
			try {
				const detail = await this.movies.getMovieDetails(movie.movieId);
				await this.prisma.movie.update({
					where: { movieId: movie.movieId },
					data: {
						title: detail.title,
						releaseDate: detail.release_date
							? dbDateOf(detail.release_date)
							: null,
						releaseYear: detail.release_date
							? Number(detail.release_date.slice(0, 4))
							: null,
					},
				});
			} catch (error) {
				this.logger.warn(
					`Could not refresh movie ${movie.movieId}: ${String(error)}`,
				);
				await this.prisma.movie.update({
					where: { movieId: movie.movieId },
					data: { updatedAt: dbNow() },
				});
			}
		}
		for (const show of shows) {
			try {
				// Fresh: premiere detection reads these persisted season air dates.
				const detail = await this.shows.getShowDetails(show.showId, {
					fresh: true,
				});
				await this.prisma.show.update({
					where: { showId: show.showId },
					data: {
						title: detail.name,
						firstAirDate: detail.first_air_date
							? dbDateOf(detail.first_air_date)
							: null,
						firstAirYear: detail.first_air_date
							? Number(detail.first_air_date.slice(0, 4))
							: null,
					},
				});
				for (const season of detail.seasons ?? []) {
					if (season.season_number <= 0) continue;
					await this.prisma.season.upsert({
						where: {
							showId_seasonNumber: {
								showId: show.showId,
								seasonNumber: season.season_number,
							},
						},
						create: {
							showId: show.showId,
							tmdbId: season.id,
							seasonNumber: season.season_number,
							name: season.name,
							airDate: season.air_date ? dbDateOf(season.air_date) : null,
							episodeCount: season.episode_count ?? null,
							posterPath: season.poster_path ?? null,
						},
						update: {
							name: season.name,
							airDate: season.air_date ? dbDateOf(season.air_date) : null,
							episodeCount: season.episode_count ?? null,
							posterPath: season.poster_path ?? null,
						},
					});
				}
			} catch (error) {
				this.logger.warn(
					`Could not refresh show ${show.showId}: ${String(error)}`,
				);
				await this.prisma.show.update({
					where: { showId: show.showId },
					data: { updatedAt: dbNow() },
				});
			}
		}
	}

	/** Runs in bounded pages, so adding accounts does not grow one DB read forever. */
	async queueDueEvents(now: Date): Promise<void> {
		let cursor: string | undefined;
		const globalReleases = new Map<string, Event | null>();
		do {
			const rows = await this.prisma.notificationSettings.findMany({
				where: { nextQueueAt: { lte: now } },
				take: 100,
				...(cursor && { skip: 1, cursor: { userDid: cursor } }),
				orderBy: { userDid: "asc" },
				include: {
					user: {
						select: { timezone: true, watchCountry: true, handle: true },
					},
				},
			});
			for (const row of rows) {
				try {
					await this.queueUserEvents(row, now, globalReleases);
					const local = localNow(now, row.user.timezone);
					const today = local.toPlainDate();
					const isFriday = local.dayOfWeek === FRIDAY;
					await this.prisma.notificationSettings.updateMany({
						where: { userDid: row.userDid, nextQueueAt: row.nextQueueAt },
						data: {
							nextQueueAt: toDate(
								local.hour < 9 || (isFriday && local.hour < 18)
									? today
									: today.add({ days: 1 }),
								local.timeZoneId,
								isFriday && local.hour >= 9 && local.hour < 18 ? 18 : 9,
							),
						},
					});
				} catch (error) {
					this.logger.warn(
						`Could not queue notifications for ${row.userDid}: ${String(error)}`,
					);
				}
			}
			cursor = rows.length === 100 ? rows.at(-1)?.userDid : undefined;
		} while (cursor);
	}

	private async queueUserEvents(
		row: Awaited<
			ReturnType<typeof this.prisma.notificationSettings.findMany>
		>[number] & {
			user: { timezone: string; watchCountry: string; handle: string };
		},
		now: Date,
		globalReleases: Map<string, Event | null>,
	): Promise<void> {
		const local = localNow(now, row.user.timezone);
		if (local.hour < 9) return;
		const today = local.toPlainDate();
		const date = today.toString();
		const devices = await this.prisma.pushDevice.findMany({
			where: { userDid: row.userDid },
		});
		if ((!row.email || !row.emailVerifiedAt) && devices.length === 0) return;
		const events: Array<[Category, Event | null]> = [];
		if (
			local.dayOfWeek === FRIDAY &&
			local.hour >= 18 &&
			(row.emailNewReleases || (devices.length && row.pushNewReleases))
		) {
			// Friday recommendations cover this week, including the coming weekend.
			const start = today.subtract({ days: 4 }).toString();
			const cacheKey = `${start}:${row.user.watchCountry}`;
			if (!globalReleases.has(cacheKey)) {
				globalReleases.set(
					cacheKey,
					await this.globalReleases(
						start,
						today.add({ days: 2 }).toString(),
						row.user.watchCountry,
					),
				);
			}
			events.push(["NewReleases", globalReleases.get(cacheKey) ?? null]);
		}
		if (
			row.emailWatchlistReleases ||
			(devices.length && row.pushWatchlistReleases)
		) {
			events.push([
				"WatchlistReleases",
				await this.watchlistReleases(row.userDid, date),
			]);
		}
		if (row.emailNewSeasons || (devices.length && row.pushNewSeasons)) {
			events.push(["NewSeasons", await this.newSeasons(row.userDid, date)]);
		}
		if (row.emailStats || (devices.length && row.pushStats)) {
			events.push(
				...(await this.statsEvents(row.userDid, today, local.timeZoneId)),
			);
		}
		for (const [category, candidate] of events) {
			if (!candidate) continue;
			let event = candidate;
			if (candidate.collection) {
				const saved = await this.prisma.notificationCollection.upsert({
					where: {
						userDid_eventKey: { userDid: row.userDid, eventKey: candidate.key },
					},
					create: {
						userDid: row.userDid,
						eventKey: candidate.key,
						title: candidate.title,
						body: candidate.body,
						heading: candidate.collection.heading,
						periodStart: candidate.collection.periodStart,
						periodEnd: candidate.collection.periodEnd,
						items: candidate.collection.items.map((item) => ({ ...item })),
						...(candidate.collection.recap && {
							recap: {
								...candidate.collection.recap,
								firstWatch: candidate.collection.recap.firstWatch
									? { ...candidate.collection.recap.firstWatch }
									: null,
								lastWatch: candidate.collection.recap.lastWatch
									? { ...candidate.collection.recap.lastWatch }
									: null,
							},
						}),
					},
					update: {},
				});
				const items = collectionItems(saved.items);
				event = {
					...candidate,
					title: saved.title,
					body: saved.body,
					collectionId: saved.id,
					path:
						category === "Stats" ||
						category === "NewReleases" ||
						items.length > 1
							? `/discover/collections/${saved.id}`
							: items[0].path,
				};
			}
			const emailEnabled = row[`email${category}`];
			const pushEnabled = row[`push${category}`];
			if (emailEnabled && row.email && row.emailVerifiedAt) {
				await this.enqueue(row.userDid, "email", category, event);
			}
			if (pushEnabled) {
				for (const device of devices)
					await this.enqueue(
						row.userDid,
						`push:${device.token}`,
						category,
						event,
					);
			}
		}
	}

	private async globalReleases(
		start: string,
		end: string,
		region: string,
	): Promise<Event | null> {
		try {
			const [movies, shows] = await Promise.all([
				this.movies.discoverReleasesBetween(start, end, region),
				this.shows.discoverPremieresBetween(start, end),
			]);
			const items: NotificationCollectionItemDto[] = [
				...movies.slice(0, 3).map((movie) => ({
					mediaId: String(movie.id),
					mediaType: "movie" as const,
					title: movie.title,
					posterPath: movie.poster_path || null,
					overview: movie.overview || "",
					releaseDate: movie.release_date || null,
					seasonNumber: null,
					path: mediaPath("movies", String(movie.id), movie.title),
				})),
				...shows.slice(0, 3).map((show) => ({
					mediaId: String(show.id),
					mediaType: "show" as const,
					title: show.name,
					posterPath: show.poster_path || null,
					overview: show.overview || "",
					releaseDate: show.first_air_date || null,
					seasonNumber: null,
					path: mediaPath("shows", String(show.id), show.name),
				})),
			];
			if (!items.length) return null;
			return {
				key: `new-releases:${start}:${region}`,
				title: "Your weekend watch starts here",
				body: releaseTeaser(items),
				collection: {
					heading: "This week’s releases",
					periodStart: start,
					periodEnd: end,
					items,
				},
			};
		} catch (error) {
			this.logger.warn(
				`Release discovery failed for ${start}/${region}: ${String(error)}`,
			);
			throw error;
		}
	}

	private async watchlistReleases(
		did: string,
		date: string,
	): Promise<Event | null> {
		const start = dbDateOf(`${date}T00:00:00.000Z`);
		const end = dbDateFromMs(start.getTime() + 24 * HOUR_MS);
		const items = await this.prisma.listItem.findMany({
			where: {
				userDid: did,
				list: { slug: "watchlist" },
				OR: [
					{ movie: { releaseDate: { gte: start, lt: end } } },
					{ show: { firstAirDate: { gte: start, lt: end } } },
				],
			},
			include: { movie: true, show: true },
			take: 20,
		});
		if (!items.length) return null;
		const selection: NotificationCollectionItemDto[] = items.flatMap((item) => {
			const media = item.movie ?? item.show;
			if (!media) return [];
			const mediaType = item.movie ? ("movie" as const) : ("show" as const);
			const id = item.movie?.movieId ?? item.show?.showId;
			if (!id) return [];
			return [
				{
					mediaId: id,
					mediaType,
					title: media.title,
					posterPath: media.posterPath,
					overview: media.overview ?? "",
					releaseDate: date,
					seasonNumber: null,
					path: mediaPath(item.movie ? "movies" : "shows", id, media.title),
				},
			];
		});
		// A title can be represented by more than one season/episode in a Watchlist.
		const seenPaths = new Set<string>();
		const unique = selection.filter((item) => {
			if (seenPaths.has(item.path)) return false;
			seenPaths.add(item.path);
			return true;
		});
		if (!unique.length) return null;
		const singleRelease = unique.length === 1 ? unique[0] : undefined;
		return {
			key: `watchlist:${date}`,
			title: singleRelease
				? `${singleRelease.title} releases today`
				: `${unique.length} from your Watchlist release today`,
			body: singleRelease
				? "From your Watchlist. Take a look."
				: releaseTeaser(unique),
			collection: {
				heading: "Your Watchlist releases",
				periodStart: date,
				periodEnd: date,
				items: unique,
			},
		};
	}

	private async newSeasons(did: string, date: string): Promise<Event | null> {
		const [items, watches] = await Promise.all([
			this.prisma.listItem.findMany({
				where: {
					userDid: did,
					list: { slug: "watchlist" },
					showId: { not: null },
				},
				select: { showId: true },
			}),
			this.prisma.trackedEpisode.findMany({
				where: { userDid: did },
				distinct: ["showId"],
				select: { showId: true },
			}),
		]);
		const showIds = [
			...new Set(
				[
					...items.map((item) => item.showId),
					...watches.map((watch) => watch.showId),
				].filter((id): id is string => !!id),
			),
		];
		if (!showIds.length) return null;
		const start = dbDateOf(`${date}T00:00:00.000Z`);
		const seasons = await this.prisma.season.findMany({
			where: {
				showId: { in: showIds },
				seasonNumber: { gt: 1 },
				airDate: {
					gte: start,
					lt: dbDateFromMs(start.getTime() + 24 * HOUR_MS),
				},
			},
			include: { show: true },
			take: 20,
		});
		if (!seasons.length) return null;
		const selection: NotificationCollectionItemDto[] = seasons.map(
			(season) => ({
				mediaId: season.showId,
				mediaType: "show",
				title: season.show.title,
				posterPath: season.posterPath ?? season.show.posterPath,
				overview: season.show.overview ?? "",
				releaseDate: date,
				seasonNumber: season.seasonNumber,
				path: `${mediaPath("shows", season.showId, season.show.title)}/seasons/${season.seasonNumber}`,
			}),
		);
		return {
			key: `new-seasons:${date}`,
			title:
				selection.length === 1
					? "A show you follow is back"
					: `${selection.length} shows you follow are back`,
			body: releaseTeaser(selection),
			collection: {
				heading: "New seasons to catch up on",
				periodStart: date,
				periodEnd: date,
				items: selection,
			},
		};
	}

	private async statsEvents(
		did: string,
		today: Temporal.PlainDate,
		timezone: string,
	): Promise<Array<[Category, Event]>> {
		const events: Array<[Category, Event]> = [];
		const periods: Array<{
			name: string;
			due: boolean;
			start: Temporal.PlainDate;
		}> = [
			{
				name: "weekly",
				due: today.dayOfWeek === MONDAY,
				start: today.subtract({ weeks: 1 }),
			},
			{
				name: "monthly",
				due: today.day === 1,
				start: today.subtract({ months: 1 }),
			},
			{
				name: "yearly",
				due: today.dayOfYear === 1,
				start: today.subtract({ years: 1 }),
			},
		];
		for (const period of periods) {
			if (!period.due) continue;
			const start = toDate(period.start, timezone);
			const end = toDate(today, timezone);
			const [movies, episodes] = await Promise.all([
				this.prisma.trackedMovie.findMany({
					where: {
						userDid: did,
						status: "watched",
						watchedDate: { gte: start, lt: end },
					},
					select: {
						watchedDate: true,
						movie: { select: { movieId: true, title: true, posterPath: true } },
					},
				}),
				this.prisma.trackedEpisode.findMany({
					where: {
						userDid: did,
						status: "watched",
						watchedDate: { gte: start, lt: end },
					},
					select: {
						watchedDate: true,
						seasonNumber: true,
						episodeNumber: true,
						show: { select: { showId: true, title: true, posterPath: true } },
					},
				}),
			]);
			const { recap, items } = buildWatchRecap(
				[
					...movies.map((watch) => ({
						...watch.movie,
						mediaId: watch.movie.movieId,
						mediaType: "movie" as const,
						watchedDate: watch.watchedDate,
					})),
					...episodes.map((watch) => ({
						...watch.show,
						mediaId: watch.show.showId,
						mediaType: "show" as const,
						watchedDate: watch.watchedDate,
						seasonNumber: watch.seasonNumber,
						episodeNumber: watch.episodeNumber,
					})),
				],
				timezone,
			);
			const periodLabel =
				period.name === "monthly"
					? period.start.toLocaleString("en", {
							month: "long",
							year: "numeric",
						})
					: period.name === "yearly"
						? String(period.start.year)
						: "week";
			const heading = `Your ${periodLabel} in review`;
			const body =
				recap.movieWatches + recap.episodeWatches === 0
					? "No dated Watches this period. Add a Watch to your Shelf to start your next recap."
					: `You watched ${recap.movieWatches} ${recap.movieWatches === 1 ? "movie" : "movies"} and ${recap.episodeWatches} ${recap.episodeWatches === 1 ? "episode" : "episodes"}. Revisit your highlights.`;
			events.push([
				"Stats",
				{
					key: `stats:${period.name}:${today.toString()}`,
					title: heading,
					body,
					collection: {
						heading,
						periodStart: period.start.toString(),
						periodEnd: today.subtract({ days: 1 }).toString(),
						items,
						recap,
					},
				},
			]);
		}
		return events;
	}

	private async enqueue(
		did: string,
		channel: string,
		category: Category | "SyncErrors",
		event: Event,
	): Promise<void> {
		await this.prisma.notificationDelivery.upsert({
			where: {
				userDid_channel_eventKey: {
					userDid: did,
					channel,
					eventKey: event.key,
				},
			},
			create: {
				userDid: did,
				channel,
				category,
				eventKey: event.key,
				title: event.title,
				body: event.body,
				url: event.path,
				collectionId: event.collectionId,
			},
			update: {},
		});
	}

	/** The address as it is now, not as it was when the batch was read. */
	private async firstWatchRecipient(userDid: string) {
		const eligible = firstWatchEligibility(this.config);
		return (
			eligible &&
			(await this.prisma.notificationSettings.findFirst({
				where: { AND: [eligible, { userDid }] },
				select: { email: true, emailVerifiedAt: true },
			}))
		);
	}

	/** The email still goes out when TMDB is down, without the posters. */
	private async firstWatchSuggestions() {
		const [popular, trending] = await Promise.allSettled([
			this.discover.onboarding(),
			this.discover.trending(),
		]);
		return firstWatchSuggestions(
			popular.status === "fulfilled" ? popular.value.items : [],
			trending.status === "fulfilled" ? trending.value.items : [],
		);
	}

	async deliverPending(): Promise<void> {
		const now = dbNow();
		const jobs = await this.prisma.notificationDelivery.findMany({
			where: {
				status: {
					in: ["pending", "sending", RATE_LIMIT_PENDING, RATE_LIMIT_SENDING],
				},
				nextAttemptAt: { lte: now },
				// An interrupted send may have gone out. Digests risk a repeat; the
				// first Watch email never does.
				NOT: { category: FIRST_WATCH_CATEGORY, status: "sending" },
			},
			orderBy: { nextAttemptAt: "asc" },
			take: 50,
			include: {
				user: { select: { notificationSettings: true } },
				collection: true,
			},
		});
		for (const job of jobs) {
			const rateLimited =
				job.status === RATE_LIMIT_PENDING || job.status === RATE_LIMIT_SENDING;
			const sending = rateLimited ? RATE_LIMIT_SENDING : "sending";
			const nextAttemptAt = dbDateFromNow(15 * 60_000);
			const claim = { id: job.id, status: sending, nextAttemptAt };
			const claimed = await this.prisma.notificationDelivery.updateMany({
				where: {
					id: job.id,
					status: job.status,
					nextAttemptAt: job.nextAttemptAt,
				},
				data: {
					status: sending,
					attempts: { increment: 1 },
					nextAttemptAt,
				},
			});
			if (!claimed.count) continue;
			let accepted = false;
			try {
				if (job.channel === "email") {
					// Read before eligibility: TMDB can be slow, and the check must be last.
					const suggestions =
						job.category === FIRST_WATCH_CATEGORY
							? await this.firstWatchSuggestions()
							: null;
					const settings = suggestions
						? await this.firstWatchRecipient(job.userDid)
						: job.user.notificationSettings;
					const enabled = suggestions
						? !!settings
						: job.user.notificationSettings?.[
								`email${job.category as Category}`
							];
					if (suggestions && settings?.emailVerifiedAt) {
						const due = dbDateFromMs(
							settings.emailVerifiedAt.getTime() + FIRST_WATCH_DELAY_MS,
						);
						// A replaced address starts its own day; this was not an attempt.
						if (due > dbNow()) {
							await this.prisma.notificationDelivery.updateMany({
								where: claim,
								data: {
									status: "pending",
									attempts: job.attempts,
									nextAttemptAt: due,
								},
							});
							continue;
						}
					}
					if (enabled && settings?.email && settings.emailVerifiedAt) {
						const shared = {
							unsubscribeUrl: unsubscribeUrl(
								this.config,
								job.userDid,
								settings.email,
								job.category,
							),
							baseUrl: this.config.FRONTEND_URL || "https://opnshelf.xyz",
						};
						await this.email.sendNotification({
							to: settings.email,
							subject: job.title,
							...(suggestions
								? firstWatchEmail({ ...shared, ...suggestions })
								: notificationEmail({
										...shared,
										title: job.title,
										body: job.body,
										url: job.url,
										collection: job.collection,
									})),
						});
						accepted = true;
					}
				} else if (job.channel.startsWith("push:")) {
					const token = job.channel.slice(5);
					const device = await this.prisma.pushDevice.findUnique({
						where: { token },
					});
					let enabled =
						job.user.notificationSettings?.[`push${job.category as Category}`];
					if (job.category === "SyncErrors") {
						const connection =
							await this.prisma.integrationConnection.findFirst({
								where: {
									id: syncErrorConnectionId(job.eventKey),
									userDid: job.userDid,
								},
								select: syncErrorSelect,
							});
						// A recorded rate limit is still useful after recovery. Pause and
						// disconnect cancel it; other warnings still require an ongoing error.
						enabled =
							!!job.user.notificationSettings?.pushSyncErrors &&
							!!connection &&
							(isSyncRateLimitNotification(job.eventKey)
								? connection.status === "active" &&
									!!(await this.prisma.notificationDelivery.findFirst({
										where: claim,
										select: { id: true },
									}))
								: syncErrorNotification(connection)?.key === job.eventKey);
					}
					if (enabled && device?.userDid === job.userDid)
						accepted = await sendPushNotification(this.prisma, token, job);
				}
				await this.prisma.notificationDelivery.updateMany({
					where: claim,
					data: { status: "sent", sentAt: dbNow() },
				});
				captureProductEvent(
					this.config,
					job.userDid,
					"notification_delivery_processed",
					{
						channel: job.channel === "email" ? "email" : "push",
						category: job.category,
						outcome: accepted ? "accepted" : "skipped",
					},
					`notification:${job.id}`,
				);
			} catch (error) {
				const attempts = job.attempts + 1;
				const final =
					attempts >= MAX_ATTEMPTS ||
					(job.category === FIRST_WATCH_CATEGORY &&
						!(error instanceof EmailNotSentError));
				await this.prisma.notificationDelivery.updateMany({
					where: claim,
					data: {
						status: final
							? "failed"
							: rateLimited
								? RATE_LIMIT_PENDING
								: "pending",
						nextAttemptAt: dbDateFromNow(Math.min(2 ** attempts, 24) * HOUR_MS),
					},
				});
				if (final)
					captureProductEvent(
						this.config,
						job.userDid,
						"notification_delivery_failed",
						{
							channel: job.channel === "email" ? "email" : "push",
							category: job.category,
						},
						`notification_failed:${job.id}`,
					);
				this.logger.warn(`Notification ${job.id} failed: ${String(error)}`);
			}
		}
	}
}
