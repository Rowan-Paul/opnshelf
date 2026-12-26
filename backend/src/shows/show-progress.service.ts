import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	ShowCatalogueService,
	type ShowColors,
} from "./show-catalogue.service";
import { clampPage, clampPageSize, paginateItems } from "../common/pagination";
import { watchDateOrderBy } from "../common/watch-ordering";
import {
	ShowsTmdbService,
	type WatchProvidersResponse,
} from "./shows-tmdb.service";
import { runInBackground } from "../tmdb/tmdb-pacer";
import { dbDateOf, dbNow, epochMs } from "../common/time";

/**
 * How many availability reads one request has in the TMDB queue at a time. A
 * queue is shared by every User and rejects what would wait over five seconds,
 * about 160 requests (ADR 0057), so an unbounded read of a long Up Next fails
 * itself and everyone else.
 */
const AVAILABILITY_BATCH_SIZE = 50;

type UpNextRow = {
	showId: string;
	totalEpisodes: number;
	episodesWatched: number;
	watchedDate: Date | null;
	createdAt: Date;
	lastSeasonNumber: number;
	lastEpisodeNumber: number;
	nextSeasonNumber: number;
	nextEpisodeNumber: number;
	nextName: string;
	nextAirDate: Date;
	nextOverview: string | null;
	nextStillPath: string | null;
	title: string;
	posterPath: string | null;
	backdropPath: string | null;
	firstAirYear: number | null;
	firstAirDate: Date | null;
	overview: string | null;
	colors: unknown;
};

type UpNextPosition = {
	showId: string;
	nextEpisode: { seasonNumber: number };
};

type WatchlistReleaseItem = {
	mediaType: "movie" | "show";
	mediaId: string;
	movie: {
		movieId: string;
		title: string;
		posterPath: string | null;
		backdropPath: string | null;
		releaseDate: Date | null;
		overview: string | null;
		colors: unknown;
	} | null;
	show: {
		showId: string;
		title: string;
		posterPath: string | null;
		backdropPath: string | null;
		firstAirDate: Date | null;
		overview: string | null;
		colors: unknown;
	} | null;
};

type ReleaseCalendarColors = {
	primary?: string;
	secondary?: string;
	accent?: string;
	muted?: string;
};

type ReleaseCalendarItem = {
	source: "watching" | "watchlist";
	mediaType: "movie" | "show";
	releaseKind: "movie" | "show" | "episode";
	releaseDate: string;
	title: string;
	subtitle?: string;
	overview?: string;
	posterPath?: string;
	backdropPath?: string;
	showId?: string;
	movieId?: string;
	seasonNumber?: number;
	episodeNumber?: number;
	colors?: ReleaseCalendarColors;
};

/**
 * Read models over a user's episode Watches: which Shows they follow, what is
 * Up Next, per-Show progress, the release calendar, and Watch history.
 */
@Injectable()
export class ShowProgressService {
	private readonly logger = new Logger(ShowProgressService.name);
	constructor(
		private prisma: PrismaService,
		private catalogue: ShowCatalogueService,
		private tmdb: ShowsTmdbService,
	) {}

	async getUserShows(userDid: string) {
		// `episodeWatchCount` counts TrackedEpisode rows, so rewatches count again:
		// this is episode Watches for the show, not distinct episodes watched.
		// Newest Watch first, undated last (ADR 0037, `watchDateOrderBy`).
		const latest = await this.prisma.$queryRaw<
			Array<{
				showId: string;
				watchedDate: Date | null;
				episodeWatchCount: number;
			}>
		>(Prisma.sql`
			SELECT "showId", "watchedDate", "episodeWatchCount"
			FROM (
				SELECT DISTINCT ON ("showId")
					"showId",
					"watchedDate",
					"createdAt",
					COUNT(*) OVER (PARTITION BY "showId")::int AS "episodeWatchCount"
				FROM "TrackedEpisode"
				WHERE "userDid" = ${userDid}
				ORDER BY "showId", "watchedDate" DESC NULLS LAST, "createdAt" DESC
			) latest
			ORDER BY "watchedDate" DESC NULLS LAST, "createdAt" DESC, "showId"
		`);
		const shows = await this.prisma.show.findMany({
			where: { showId: { in: latest.map(({ showId }) => showId) } },
		});
		const showById = new Map(shows.map((show) => [show.showId, show]));

		return latest.flatMap((watch) => {
			const show = showById.get(watch.showId);
			return show ? [{ ...watch, show }] : [];
		});
	}

	/**
	 * @param readOnly - skip warming availability and storing missing colors, for
	 * a viewer whose session the PDS still has to accept (ADR 0066)
	 */
	async getUserUpNext(
		userDid: string,
		page: number = 1,
		pageSize: number = 8,
		sortBy: "lastWatched" | "title" | "progress" = "lastWatched",
		sortOrder: "asc" | "desc" = "desc",
		showIdFilter?: string,
		services?: string,
		readOnly = false,
	) {
		const matchingItems = await this.loadUserUpNext(
			userDid,
			showIdFilter,
			services,
		);
		const dir = sortOrder === "asc" ? 1 : -1;
		matchingItems.sort((a, b) => {
			switch (sortBy) {
				case "title":
					return dir * a.show.title.localeCompare(b.show.title);
				case "progress": {
					const pA =
						a.totalEpisodes > 0 ? a.episodesWatched / a.totalEpisodes : 0;
					const pB =
						b.totalEpisodes > 0 ? b.episodesWatched / b.totalEpisodes : 0;
					return dir * (pA - pB);
				}
				default:
					// ADR 0037: undated Watches sort after dated ones whichever way
					// the list runs, so this comparison sits outside `dir`.
					if (a.isUndated !== b.isUndated) return a.isUndated ? 1 : -1;
					return (
						dir * (epochMs(a.latestWatchedDate) - epochMs(b.latestWatchedDate))
					);
			}
		});

		const pagination = paginateItems(
			matchingItems,
			clampPage(page),
			clampPageSize(pageSize, 50),
		);
		if (!services && !readOnly) {
			// From this page on, so paging through the queue warms the rest of it.
			const start = (pagination.page - 1) * pagination.pageSize;
			this.warmAvailability(
				matchingItems.slice(start, start + AVAILABILITY_BATCH_SIZE),
			);
		}
		const pagedItems = pagination.items.map(
			({ isUndated: _isUndated, ...item }) => item,
		);
		if (readOnly) return { ...pagination, items: pagedItems };
		await Promise.all(
			pagedItems.map(async (item) => {
				if (item.show.colors?.primary) return;
				item.show.colors =
					(await this.catalogue.ensureShowHasColors(item.showId)) ?? undefined;
			}),
		);

		return { ...pagination, items: pagedItems };
	}

	/** Complete next-episode positions for internal consumers, without page decoration. */
	async getUserUpNextPositions(userDid: string) {
		const items = await this.loadUserUpNext(userDid);
		return items.map(({ showId, nextEpisode }) => ({
			showId,
			nextEpisode: {
				seasonNumber: nextEpisode.seasonNumber,
				episodeNumber: nextEpisode.episodeNumber,
			},
		}));
	}

	private async loadUserUpNext(
		userDid: string,
		showIdFilter?: string,
		services?: string,
	) {
		const now = dbNow();
		const showFilter = showIdFilter
			? Prisma.sql`AND "showId" = ${showIdFilter}`
			: Prisma.empty;

		// Aggregated in Postgres, so one row per Show comes back instead of one per
		// Watch. Season 0 is excluded throughout. The anchor is the latest Watch,
		// undated last (ADR 0037, `watchDateOrderBy`). Ties on watch date go to the
		// furthest Episode before `createdAt`: a bulk add gives a whole season one
		// date, and insert order is arbitrary (#633).
		const rows = await this.prisma.$queryRaw<UpNextRow[]>(Prisma.sql`
			WITH watches AS (
				SELECT "showId", "seasonNumber", "episodeNumber", "watchedDate", "createdAt"
				FROM "TrackedEpisode"
				WHERE "userDid" = ${userDid} AND "seasonNumber" != 0 ${showFilter}
			),
			anchors AS (
				SELECT DISTINCT ON ("showId") *
				FROM watches
				ORDER BY "showId", "watchedDate" DESC NULLS LAST,
					"seasonNumber" DESC, "episodeNumber" DESC, "createdAt" DESC
			),
			watched AS (
				SELECT "showId", COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT "showId", "seasonNumber", "episodeNumber" FROM watches
				) episodes
				GROUP BY "showId"
			)
			SELECT
				a."showId",
				aired.count AS "totalEpisodes",
				watched.count AS "episodesWatched",
				a."watchedDate",
				a."createdAt",
				a."seasonNumber" AS "lastSeasonNumber",
				a."episodeNumber" AS "lastEpisodeNumber",
				next."seasonNumber" AS "nextSeasonNumber",
				next."episodeNumber" AS "nextEpisodeNumber",
				next."name" AS "nextName",
				next."airDate" AS "nextAirDate",
				next."overview" AS "nextOverview",
				next."stillPath" AS "nextStillPath",
				s."title",
				s."posterPath",
				s."backdropPath",
				s."firstAirYear",
				s."firstAirDate",
				s."overview",
				s."colors"
			FROM anchors a
			JOIN watched ON watched."showId" = a."showId"
			JOIN "Show" s ON s."showId" = a."showId"
			-- Lateral, so each Show is an index lookup: a grouped join makes the
			-- planner read every Episode in the catalogue.
			CROSS JOIN LATERAL (
				SELECT COUNT(*)::int AS count
				FROM "Episode" e
				WHERE e."showId" = a."showId"
					AND e."seasonNumber" != 0
					AND e."airDate" <= ${now}
			) aired
			CROSS JOIN LATERAL (
				SELECT *
				FROM "Episode" e
				WHERE e."showId" = a."showId"
					AND e."seasonNumber" != 0
					AND e."airDate" <= ${now}
					AND (e."seasonNumber", e."episodeNumber")
						> (a."seasonNumber", a."episodeNumber")
				ORDER BY e."seasonNumber", e."episodeNumber"
				LIMIT 1
			) next
			WHERE watched.count < aired.count
			ORDER BY a."watchedDate" DESC NULLS LAST, a."seasonNumber" DESC,
				a."episodeNumber" DESC, a."createdAt" DESC, a."showId"
		`);

		if (rows.length === 0) return [];

		const items = rows.map((row) => ({
			showId: row.showId,
			totalEpisodes: row.totalEpisodes,
			episodesWatched: row.episodesWatched,
			/**
			 * Internal only, stripped before the response: `latestWatchedDate`
			 * falls back to `createdAt` for an undated anchor, so sorting on it
			 * alone would rank an undated Watch by the moment it was logged —
			 * the invented date ADR 0037 rejects.
			 */
			isUndated: row.watchedDate === null,
			latestWatchedDate: (row.watchedDate ?? row.createdAt).toISOString(),
			lastWatched: {
				seasonNumber: row.lastSeasonNumber,
				episodeNumber: row.lastEpisodeNumber,
			},
			nextEpisode: {
				seasonNumber: row.nextSeasonNumber,
				episodeNumber: row.nextEpisodeNumber,
				name: row.nextName,
				airDate: row.nextAirDate.toISOString(),
				overview: row.nextOverview ?? undefined,
				stillPath: row.nextStillPath ?? undefined,
			},
			show: {
				showId: row.showId,
				title: row.title,
				posterPath: row.posterPath ?? undefined,
				backdropPath: row.backdropPath ?? undefined,
				firstAirYear: row.firstAirYear ?? undefined,
				firstAirDate: row.firstAirDate?.toISOString(),
				overview: row.overview ?? undefined,
				colors: (row.colors ?? undefined) as ShowColors | undefined,
			},
		}));

		if (!services) return items;

		const [settings, availability] = await Promise.all([
			this.prisma.user.findUniqueOrThrow({
				where: { did: userDid },
				select: { watchCountry: true, streamingServiceIds: true },
			}),
			this.readAvailability(items),
		]);
		const serviceIds =
			services === "mine"
				? settings.streamingServiceIds
				: services.split(",").map(Number);
		return items.filter((_item, index) =>
			availability[index].results[settings.watchCountry]?.flatrate?.some(
				(service) => serviceIds.includes(service.provider_id),
			),
		);
	}

	/** Availability per item, in order. Rejects on the first failed read. */
	private async readAvailability(items: UpNextPosition[]) {
		const availability: WatchProvidersResponse[] = [];
		for (let i = 0; i < items.length; i += AVAILABILITY_BATCH_SIZE) {
			const batch = items.slice(i, i + AVAILABILITY_BATCH_SIZE);
			availability.push(
				...(await Promise.all(
					batch.map((item) =>
						this.tmdb.getUpNextAvailability(
							item.showId,
							item.nextEpisode.seasonNumber,
						),
					),
				)),
			);
		}
		return availability;
	}

	/**
	 * Caches what a filtered request will read. Not awaited: only a filtered
	 * request depends on availability, so a TMDB outage cannot hide the queue,
	 * and visitors' TMDB reads go first. A filtered request that arrives while
	 * this runs takes over the reads it shares.
	 */
	private warmAvailability(items: UpNextPosition[]) {
		runInBackground(() => this.readAvailability(items)).catch(() => {
			this.logger.warn("Could not warm some Up Next availability reads");
		});
	}

	async getUserReleaseCalendar(
		userDid: string,
		query?: { startDate?: string; endDate?: string },
	) {
		// Parse date range or default to all upcoming dates
		const startDate = query?.startDate
			? dbDateOf(query.startDate)
			: dbDateOf("1970-01-01");
		const endDate = query?.endDate
			? dbDateOf(query.endDate)
			: dbDateOf("2099-12-31");

		// Get shows the user is watching (has tracked episodes for)
		// `groupBy` runs in Postgres; `distinct` would load every Watch to dedupe.
		const trackedEpisodes = await this.prisma.trackedEpisode.groupBy({
			by: ["showId"],
			where: { userDid },
		});

		const showIds = trackedEpisodes.map((t) => t.showId);

		// Query episodes from watched shows with air dates in range
		const episodes = await this.prisma.episode.findMany({
			where: {
				showId: { in: showIds },
				airDate: {
					gte: startDate,
					lte: endDate,
				},
			},
			include: {
				season: {
					include: {
						show: true,
					},
				},
			},
			orderBy: { airDate: "asc" },
		});

		const watchingItems: ReleaseCalendarItem[] = episodes.map((episode) => {
			const show = episode.season.show;

			return {
				source: "watching" as const,
				mediaType: "show" as const,
				releaseKind: "episode" as const,
				releaseDate: episode.airDate?.toISOString().split("T")[0] ?? "",
				title: show.title,
				subtitle: `S${episode.seasonNumber} E${episode.episodeNumber} · ${episode.name}`,
				overview: episode.overview ?? show.overview ?? undefined,
				posterPath: show.posterPath ?? undefined,
				backdropPath: show.backdropPath ?? undefined,
				showId: show.showId,
				seasonNumber: episode.seasonNumber,
				episodeNumber: episode.episodeNumber,
				colors: (show.colors ?? undefined) as ReleaseCalendarColors | undefined,
			};
		});

		// Get watchlist
		const watchlist = await this.prisma.list.findFirst({
			where: { userDid, slug: "watchlist" },
			select: {
				items: {
					where: {
						OR: [
							{
								mediaType: "movie",
								movie: {
									releaseDate: {
										gte: startDate,
										lte: endDate,
									},
								},
							},
							{
								mediaType: "show",
								show: {
									firstAirDate: {
										gte: startDate,
										lte: endDate,
									},
								},
							},
						],
					},
					select: {
						mediaType: true,
						mediaId: true,
						movie: {
							select: {
								movieId: true,
								title: true,
								posterPath: true,
								backdropPath: true,
								releaseDate: true,
								overview: true,
								colors: true,
							},
						},
						show: {
							select: {
								showId: true,
								title: true,
								posterPath: true,
								backdropPath: true,
								firstAirDate: true,
								overview: true,
								colors: true,
							},
						},
					},
				},
			},
		});

		const watchlistItems: ReleaseCalendarItem[] = (
			watchlist?.items ?? []
		).flatMap((item): ReleaseCalendarItem[] => {
			const watchlistItem = item as WatchlistReleaseItem;

			if (watchlistItem.mediaType === "movie" && watchlistItem.movie) {
				return [
					{
						source: "watchlist" as const,
						mediaType: "movie" as const,
						releaseKind: "movie" as const,
						releaseDate:
							watchlistItem.movie.releaseDate?.toISOString().split("T")[0] ??
							"",
						title: watchlistItem.movie.title,
						subtitle: "Watchlist movie release",
						overview: watchlistItem.movie.overview ?? undefined,
						posterPath: watchlistItem.movie.posterPath ?? undefined,
						backdropPath: watchlistItem.movie.backdropPath ?? undefined,
						movieId: watchlistItem.movie.movieId,
						colors: watchlistItem.movie.colors as
							| ReleaseCalendarColors
							| undefined,
					},
				];
			}

			if (watchlistItem.mediaType === "show" && watchlistItem.show) {
				return [
					{
						source: "watchlist" as const,
						mediaType: "show" as const,
						releaseKind: "show" as const,
						releaseDate:
							watchlistItem.show.firstAirDate?.toISOString().split("T")[0] ??
							"",
						title: watchlistItem.show.title,
						subtitle: "Watchlist series release",
						overview: watchlistItem.show.overview ?? undefined,
						posterPath: watchlistItem.show.posterPath ?? undefined,
						backdropPath: watchlistItem.show.backdropPath ?? undefined,
						showId: watchlistItem.show.showId,
						colors: watchlistItem.show.colors as
							| ReleaseCalendarColors
							| undefined,
					},
				];
			}

			return [];
		});

		const episodeReleaseDates = new Set(
			watchingItems.map((item) => `${item.showId}:${item.releaseDate}`),
		);
		const items: ReleaseCalendarItem[] = [...watchingItems, ...watchlistItems]
			.filter(
				(item) =>
					item.releaseDate &&
					// Episode airings already represent this show's premiere that day.
					!(
						item.releaseKind === "show" &&
						episodeReleaseDates.has(`${item.showId}:${item.releaseDate}`)
					),
			)
			.sort((left, right) => {
				const releaseDateCompare =
					epochMs(left.releaseDate) - epochMs(right.releaseDate);
				if (releaseDateCompare !== 0) {
					return releaseDateCompare;
				}

				return left.title.localeCompare(right.title);
			});

		return {
			items,
			total: items.length,
		};
	}

	async getEpisodeWatchHistory(userDid: string, showId: string) {
		return this.prisma.trackedEpisode.findMany({
			where: { userDid, showId },
			orderBy: watchDateOrderBy(),
		});
	}

	async getShowProgress(userDid: string, showIds: string[]) {
		const ids = [...new Set(showIds)];
		const now = dbNow();
		const watches = await this.prisma.trackedEpisode.findMany({
			where: { userDid, showId: { in: ids } },
			select: { showId: true, seasonNumber: true, episodeNumber: true },
		});
		const loadMetadata = () =>
			Promise.all([
				this.prisma.season.findMany({
					where: { showId: { in: ids }, seasonNumber: { gt: 0 } },
					select: { showId: true, seasonNumber: true, episodeCount: true },
				}),
				this.prisma.episode.findMany({
					where: { showId: { in: ids }, seasonNumber: { gt: 0 } },
					select: {
						showId: true,
						seasonNumber: true,
						episodeNumber: true,
						airDate: true,
					},
				}),
			]);
		const [seasons, episodes] = await loadMetadata();
		const watchedByShow = new Map<string, Set<string>>();
		for (const watch of watches) {
			const entries = watchedByShow.get(watch.showId) ?? new Set<string>();
			entries.add(`${watch.seasonNumber}:${watch.episodeNumber}`);
			watchedByShow.set(watch.showId, entries);
		}
		const seasonsByShow = new Map<string, typeof seasons>();
		for (const season of seasons) {
			const entries = seasonsByShow.get(season.showId) ?? [];
			entries.push(season);
			seasonsByShow.set(season.showId, entries);
		}
		const episodesByShow = new Map<string, Map<number, typeof episodes>>();
		for (const episode of episodes) {
			const { showId, seasonNumber } = episode;
			let bySeason = episodesByShow.get(showId);
			if (!bySeason) {
				bySeason = new Map();
				episodesByShow.set(showId, bySeason);
			}
			const entries = bySeason.get(seasonNumber);
			if (entries) entries.push(episode);
			else bySeason.set(seasonNumber, [episode]);
		}

		return ids.map((showId) => {
			const showSeasons = seasonsByShow.get(showId) ?? [];
			const bySeason = episodesByShow.get(showId);
			const isComplete =
				showSeasons.length > 0 &&
				showSeasons.every(
					(season) =>
						(bySeason?.get(season.seasonNumber)?.length ?? 0) ===
						season.episodeCount,
				);
			const watched = watchedByShow.get(showId) ?? new Set<string>();
			if (!isComplete) {
				return {
					showId,
					hasWatches: watched.size > 0,
					episodesWatched: watched.size,
					episodesTotal: 0,
					state: "unavailable" as const,
					remainingEpisodes: 0,
					percentage: 0,
					seasons: [],
				};
			}

			let episodesWatched = 0;
			let episodesTotal = 0;
			const seasonProgress = showSeasons.map((season) => {
				const seasonEpisodes = bySeason?.get(season.seasonNumber) ?? [];
				let aired = 0;
				let watchedCount = 0;
				for (const episode of seasonEpisodes) {
					if (episode.airDate === null || episode.airDate > now) continue;
					aired++;
					if (watched.has(`${season.seasonNumber}:${episode.episodeNumber}`))
						watchedCount++;
				}
				episodesWatched += watchedCount;
				episodesTotal += aired;
				const remainingEpisodes = Math.max(aired - watchedCount, 0);
				return {
					seasonNumber: season.seasonNumber,
					episodesWatched: watchedCount,
					episodesTotal: aired,
					state:
						aired === 0 || watchedCount === 0
							? ("unwatched" as const)
							: watchedCount === aired
								? ("complete" as const)
								: ("partial" as const),
					remainingEpisodes,
					percentage:
						aired === 0 ? 0 : Math.round((watchedCount / aired) * 100),
				};
			});
			const remainingEpisodes = Math.max(episodesTotal - episodesWatched, 0);
			return {
				showId,
				hasWatches: watched.size > 0,
				episodesWatched,
				episodesTotal,
				state:
					episodesTotal === 0 || episodesWatched === 0
						? ("unwatched" as const)
						: episodesWatched === episodesTotal
							? ("complete" as const)
							: ("partial" as const),
				remainingEpisodes,
				percentage:
					episodesTotal === 0
						? 0
						: Math.round((episodesWatched / episodesTotal) * 100),
				seasons: seasonProgress,
			};
		});
	}
}
