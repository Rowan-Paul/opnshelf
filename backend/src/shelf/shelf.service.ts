import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	clampPage,
	clampPageSize,
	getPaginationMeta,
	type PaginatedResult,
} from "../common/pagination";

interface ShelfItem {
	id: string;
	type: "movie" | "episode";
	watchedDate: Date | null;
	createdAt: Date;
	data: MovieData | EpisodeData;
}

interface MovieData {
	id: string;
	movieId: string;
	title: string;
	posterPath?: string;
	backdropPath?: string;
	releaseYear?: number;
	releaseDate?: Date;
	overview?: string;
	colors?: unknown;
	watchedDate: Date | null;
	watchCount: number;
	dayCount?: number;
	dayKey?: string;
	createdAt: Date;
}

interface EpisodeData {
	groupedEpisodes?: number;
	id: string;
	showId: string;
	showTitle: string;
	seasonNumber: number;
	episodeNumber: number;
	episodeTitle?: string;
	posterPath?: string;
	backdropPath?: string;
	stillPath?: string;
	firstAirYear?: number;
	firstAirDate?: Date;
	overview?: string;
	colors?: unknown;
	watchedDate: Date | null;
	watchCount: number;
	dayCount?: number;
	dayKey?: string;
	createdAt: Date;
}

interface RawShelfRow {
	groupedEpisodes?: number;
	groupedWatches?: number;
	trackedId: string;
	type: "movie" | "episode";
	watchedDate: Date | null;
	createdAt: Date;
	watchCount: bigint;
	dayCount?: number;
	dayKey?: string;
	colors: unknown;
	movieId: string | null;
	showId: string | null;
	title: string;
	posterPath: string | null;
	backdropPath: string | null;
	stillPath: string | null;
	releaseYear: number | null;
	releaseDate: Date | null;
	seasonNumber: number | null;
	episodeNumber: number | null;
	episodeName: string | null;
	firstAirYear: number | null;
	firstAirDate: Date | null;
	overview: string | null;
}

interface RawActivityRow {
	dayKey: string;
	count: number;
}

type ShelfActivitySummary = {
	watchedLast7Days: number;
	watchedLast30Days: number;
	dailyActivity: Array<{
		date: string;
		count: number;
	}>;
};

@Injectable()
export class ShelfService {
	constructor(private prisma: PrismaService) {}

	async getUserShelf(
		userDid: string,
		page: number = 1,
		pageSize: number = 20,
		type?: "movie" | "episode",
		search?: string,
		sortOrder: "asc" | "desc" = "desc",
		groupEpisodes?: "day" | "show",
		episodeGroupId?: string,
		includeDayCounts = false,
	): Promise<PaginatedResult<ShelfItem> & { shelfToday?: string }> {
		const safePageSize = clampPageSize(pageSize, 50);
		const requestedPage = clampPage(page);
		const searchTerm = search?.trim();
		const sortDirection =
			sortOrder === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;

		const preview = !!episodeGroupId && !!groupEpisodes;
		if (preview) type = "episode";
		const grouped = !preview && groupEpisodes && type !== "movie";
		const owner =
			includeDayCounts || (type !== "movie" && groupEpisodes === "day")
				? await this.prisma.user.findUnique({
						where: { did: userDid },
						select: { timezone: true },
					})
				: null;
		const timezone = shelfTimezone(owner?.timezone);
		const day =
			owner && groupEpisodes === "day"
				? Prisma.sql`, (te."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`
				: Prisma.empty;
		const sameDay =
			owner && groupEpisodes === "day"
				? Prisma.sql`AND (te."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date
				IS NOT DISTINCT FROM (anchor."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`
				: Prisma.empty;
		const episodeFilter = preview
			? Prisma.sql`AND EXISTS (
				SELECT 1 FROM "TrackedEpisode" anchor WHERE anchor.id = ${episodeGroupId.replace(/^episode:/, "")}
				AND anchor."userDid" = te."userDid" AND anchor."showId" = te."showId" ${sameDay}
				)`
			: searchTerm
				? Prisma.sql`AND s.title ILIKE ${`%${searchTerm}%`}`
				: Prisma.empty;
		const groups = Prisma.sql`
			FROM "TrackedEpisode" te JOIN "Show" s ON s."showId" = te."showId"
			WHERE te."userDid" = ${userDid} ${episodeFilter}
			GROUP BY te."showId" ${day}`;
		// Build count queries conditionally based on type filter
		const countPromises: Promise<number>[] = [];
		if (!type || type === "movie") {
			countPromises.push(
				this.prisma.trackedMovie.count({
					where: {
						userDid,
						movie: searchTerm
							? {
									title: {
										contains: searchTerm,
										mode: "insensitive",
									},
								}
							: undefined,
					},
				}),
			);
		} else {
			countPromises.push(Promise.resolve(0));
		}
		if (preview) {
			countPromises.push(
				this.prisma
					.$queryRaw<{ total: number }[]>(
						Prisma.sql`SELECT COUNT(*)::int AS total FROM "TrackedEpisode" te WHERE te."userDid" = ${userDid} ${episodeFilter}`,
					)
					.then((rows) => rows[0].total),
			);
		} else if (grouped) {
			countPromises.push(
				this.prisma
					.$queryRaw<{ total: number }[]>(
						Prisma.sql`SELECT COUNT(*)::int AS total FROM (SELECT 1 ${groups}) grouped`,
					)
					.then((rows) => rows[0].total),
			);
		} else if (!type || type === "episode") {
			countPromises.push(
				this.prisma.trackedEpisode.count({
					where: {
						userDid,
						show: searchTerm
							? {
									title: {
										contains: searchTerm,
										mode: "insensitive",
									},
								}
							: undefined,
					},
				}),
			);
		} else {
			countPromises.push(Promise.resolve(0));
		}

		const [trackedMovieCount, trackedEpisodeCount] =
			await Promise.all(countPromises);
		const dividerDay =
			includeDayCounts && owner
				? Prisma.sql`(shelf."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`
				: null;
		const dayColumns = dividerDay
			? Prisma.sql`
                 to_char(${dividerDay}, 'YYYY-MM-DD') AS "dayKey",
                 COUNT(*) OVER (PARTITION BY ${dividerDay})::int AS "dayCount"`
			: Prisma.sql`NULL::text AS "dayKey", NULL::int AS "dayCount"`;
		const total = trackedMovieCount + trackedEpisodeCount;
		const pagination = getPaginationMeta(total, requestedPage, safePageSize);
		const currentPage = pagination.page;
		const offset = (currentPage - 1) * safePageSize;

		// Build search conditions for raw SQL
		const movieSearchCondition = searchTerm
			? Prisma.sql`AND m.title ILIKE ${`%${searchTerm}%`}`
			: Prisma.empty;
		const groupJoin = grouped
			? Prisma.sql`
			JOIN (
			SELECT (array_agg(te.id ORDER BY te."watchedDate" DESC NULLS LAST, te."createdAt" DESC, te.id DESC))[1] AS id,
			COUNT(DISTINCT (te."seasonNumber",te."episodeNumber"))::int AS "groupedEpisodes",
			COUNT(*)::int AS "groupedWatches"
			${groups}
			) g ON g.id = te.id`
			: Prisma.empty;

		// Build the UNION query conditionally based on type filter
		const movieQuery = Prisma.sql`
			SELECT
				'movie:' || tm.id AS "trackedId",
				'movie' AS "type", NULL::int AS "groupedEpisodes", NULL::int AS "groupedWatches",
				tm."watchedDate" AS "watchedDate",
				tm."createdAt" AS "createdAt",
				m.colors AS "colors",
				tm."watchedDate" IS NULL AS "isUndated",
				tm."watchedDate" AS "sortDate",
				tm."movieId" AS "movieId",
				NULL::text AS "showId",
				m.title AS "title",
				m."posterPath" AS "posterPath",
				m."backdropPath" AS "backdropPath",
				NULL::text AS "stillPath",
				m."releaseYear" AS "releaseYear",
				m."releaseDate" AS "releaseDate",
				NULL::integer AS "seasonNumber",
				NULL::integer AS "episodeNumber",
				NULL::text AS "episodeName",
				NULL::integer AS "firstAirYear",
				NULL::timestamp AS "firstAirDate",
				m.overview AS "overview"
			FROM "TrackedMovie" tm
			INNER JOIN "Movie" m ON m."movieId" = tm."movieId"
			WHERE tm."userDid" = ${userDid}
				${movieSearchCondition}
		`;

		const episodeQuery = Prisma.sql`
			SELECT
				'episode:' || te.id AS "trackedId",
				 'episode' AS "type", ${grouped ? Prisma.sql`g."groupedEpisodes"` : Prisma.sql`NULL::int`} AS "groupedEpisodes",
				${grouped ? Prisma.sql`g."groupedWatches"` : Prisma.sql`NULL::int`} AS "groupedWatches",
				te."watchedDate" AS "watchedDate",
				te."createdAt" AS "createdAt",
				s.colors AS "colors",
				te."watchedDate" IS NULL AS "isUndated",
				te."watchedDate" AS "sortDate",
				NULL::text AS "movieId",
				te."showId" AS "showId",
				s.title AS "title",
				s."posterPath" AS "posterPath",
				s."backdropPath" AS "backdropPath",
				ep."stillPath" AS "stillPath",
				NULL::integer AS "releaseYear",
				NULL::timestamp AS "releaseDate",
				te."seasonNumber" AS "seasonNumber",
				te."episodeNumber" AS "episodeNumber",
				ep.name AS "episodeName",
				s."firstAirYear" AS "firstAirYear",
				s."firstAirDate" AS "firstAirDate",
				ep.overview AS "overview"
			FROM "TrackedEpisode" te ${groupJoin}
			INNER JOIN "Show" s ON s."showId" = te."showId"
			LEFT JOIN "Episode" ep ON ep."showId" = te."showId"
				AND ep."seasonNumber" = te."seasonNumber"
				AND ep."episodeNumber" = te."episodeNumber"
			WHERE te."userDid" = ${userDid}
				${episodeFilter}
		`;

		let shelfQuery: Prisma.Sql;
		if (type === "movie") {
			shelfQuery = Prisma.sql`(${movieQuery})`;
		} else if (type === "episode") {
			shelfQuery = Prisma.sql`(${episodeQuery})`;
		} else {
			shelfQuery = Prisma.sql`(
				${movieQuery}
				UNION ALL
				${episodeQuery}
			)`;
		}

		// Materialize the ordered page before counting rewatches. Day totals, when requested,
		// must see every filtered row before pagination.
		const rows =
			total === 0
				? []
				: await this.prisma.$queryRaw<RawShelfRow[]>(Prisma.sql`
					WITH page AS MATERIALIZED (
						SELECT shelf.*, ${dayColumns} FROM ${shelfQuery} shelf
						ORDER BY shelf."isUndated" ASC,
							shelf."sortDate" ${sortDirection} NULLS LAST,
							shelf."createdAt" ${sortDirection},
							shelf."type" ${sortDirection},
							shelf."trackedId" ${sortDirection}
						OFFSET ${offset} LIMIT ${safePageSize}
					), movie_counts AS (
						SELECT tm."movieId", COUNT(*) AS count
						FROM "TrackedMovie" tm
						WHERE tm."userDid" = ${userDid}
							AND tm."movieId" IN (SELECT "movieId" FROM page WHERE type = 'movie')
						GROUP BY tm."movieId"
					), episode_counts AS (
						SELECT te."showId", te."seasonNumber", te."episodeNumber", COUNT(*) AS count
						FROM "TrackedEpisode" te
						WHERE te."userDid" = ${userDid}
							AND (te."showId", te."seasonNumber", te."episodeNumber") IN (
								SELECT "showId", "seasonNumber", "episodeNumber" FROM page WHERE type = 'episode'
							)
						GROUP BY te."showId", te."seasonNumber", te."episodeNumber"
					)
					SELECT
						shelf."trackedId", shelf."groupedEpisodes", shelf."groupedWatches", shelf."dayCount", shelf."dayKey",
						shelf."type",
						shelf."watchedDate",
						shelf."createdAt",
						CASE WHEN shelf.type = 'movie' THEN mc.count ELSE ec.count END AS "watchCount",
							shelf.colors,
						shelf."movieId",
						shelf."showId",
						shelf."title",
						shelf."posterPath",
						shelf."backdropPath",
						shelf."stillPath",
						shelf."releaseYear",
						shelf."releaseDate",
						shelf."seasonNumber",
						shelf."episodeNumber",
						shelf."episodeName",
						shelf."firstAirYear",
						shelf."firstAirDate",
						shelf."overview"
					FROM page shelf
						LEFT JOIN movie_counts mc ON mc."movieId" = shelf."movieId"
						LEFT JOIN episode_counts ec ON ec."showId" = shelf."showId"
							AND ec."seasonNumber" = shelf."seasonNumber"
							AND ec."episodeNumber" = shelf."episodeNumber"
					ORDER BY
						shelf."isUndated" ASC,
						shelf."sortDate" ${sortDirection} NULLS LAST,
						shelf."createdAt" ${sortDirection},
						shelf."type" ${sortDirection},
						shelf."trackedId" ${sortDirection}
				`);

		// Catalogue upserts populate colors; scripts/backfill-catalogue-colors.cjs
		// repairs legacy NULL palettes. List reads never download posters.
		const items = rows.map((row) => {
			if (row.type === "movie" && row.movieId) {
				const colors = row.colors ?? null;
				return {
					id: row.trackedId,
					type: "movie" as const,
					watchedDate: row.watchedDate,
					createdAt: row.createdAt,
					data: {
						id: row.trackedId,
						movieId: row.movieId,
						title: row.title,
						posterPath: row.posterPath ?? undefined,
						backdropPath: row.backdropPath ?? undefined,
						releaseYear: row.releaseYear ?? undefined,
						releaseDate: row.releaseDate ?? undefined,
						overview: row.overview ?? undefined,
						colors,
						watchedDate: row.watchedDate,
						watchCount: Number(row.watchCount),
						dayCount: row.dayCount ?? undefined,
						dayKey: row.dayKey ?? undefined,
						createdAt: row.createdAt,
					},
				};
			}

			if (
				row.type === "episode" &&
				row.showId &&
				row.seasonNumber !== null &&
				row.episodeNumber !== null
			) {
				const colors = row.colors ?? null;
				return {
					id: row.trackedId,
					type: "episode" as const,
					watchedDate: row.watchedDate,
					createdAt: row.createdAt,
					data: {
						id: row.trackedId,
						showId: row.showId,
						showTitle: row.title,
						// Rewatches of one episode also collapse, so they still need the list.
						groupedEpisodes:
							(row.groupedWatches ?? 0) > 1 ? row.groupedEpisodes : undefined,
						seasonNumber: row.seasonNumber,
						episodeNumber: row.episodeNumber,
						episodeTitle: row.episodeName ?? undefined,
						posterPath: row.posterPath ?? undefined,
						backdropPath: row.backdropPath ?? undefined,
						stillPath: row.stillPath ?? undefined,
						firstAirYear: row.firstAirYear ?? undefined,
						firstAirDate: row.firstAirDate ?? undefined,
						overview: row.overview ?? undefined,
						colors,
						watchedDate: row.watchedDate,
						watchCount: Number(row.watchCount),
						dayCount: row.dayCount ?? undefined,
						dayKey: row.dayKey ?? undefined,
						createdAt: row.createdAt,
					},
				};
			}

			throw new Error(`Invalid shelf row for user ${userDid}`);
		});

		return {
			...pagination,
			items,
			...(includeDayCounts && owner
				? { shelfToday: buildTrailingDayKeys(timezone, 1)[0] }
				: {}),
		};
	}

	async getUserActivitySummary(userDid: string): Promise<ShelfActivitySummary> {
		const user = await this.prisma.user.findUnique({
			where: { did: userDid },
			select: { timezone: true },
		});

		if (!user) {
			throw new NotFoundException("User not found");
		}

		const dailyKeys = buildTrailingDayKeys(user.timezone, 30);
		const startDayKey = dailyKeys[0];
		const endDayKey = dailyKeys[dailyKeys.length - 1];

		const rows = await this.prisma.$queryRaw<RawActivityRow[]>(Prisma.sql`
			SELECT
				TO_CHAR(activity."localDay", 'YYYY-MM-DD') AS "dayKey",
				COUNT(*)::integer AS "count"
			FROM (
				SELECT
					(tm."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${user.timezone})::date AS "localDay"
				FROM "TrackedMovie" tm
				WHERE tm."userDid" = ${userDid}
					AND tm."status" = 'watched'
					AND tm."watchedDate" IS NOT NULL

				UNION ALL

				SELECT
					(te."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${user.timezone})::date AS "localDay"
				FROM "TrackedEpisode" te
				WHERE te."userDid" = ${userDid}
					AND te."status" = 'watched'
					AND te."watchedDate" IS NOT NULL
			) activity
			WHERE activity."localDay" BETWEEN CAST(${startDayKey} AS DATE) AND CAST(${endDayKey} AS DATE)
			GROUP BY activity."localDay"
			ORDER BY activity."localDay" ASC
		`);

		const countsByDay = new Map(
			rows.map((row) => [row.dayKey, Number(row.count)]),
		);
		const dailyActivity = dailyKeys.map((date) => ({
			date,
			count: countsByDay.get(date) ?? 0,
		}));
		const watchedLast30Days = dailyActivity.reduce(
			(sum, bucket) => sum + bucket.count,
			0,
		);
		const watchedLast7Days = dailyActivity
			.slice(-7)
			.reduce((sum, bucket) => sum + bucket.count, 0);

		return {
			watchedLast7Days,
			watchedLast30Days,
			dailyActivity,
		};
	}

	/**
	 * Derive whether a user's historical watch records are still streaming in
	 * from their PDS, so the shelf can show a "syncing your watch history…"
	 * indicator instead of a misleading empty state right after sign-up.
	 *
	 * There is no explicit "backfill complete" signal from Tab, so we infer it
	 * from two timestamps the ingester maintains (see IngesterService):
	 *   - backfillStartedAt: stamped when the repo is registered at sign-in/up.
	 *   - lastIngestAt: bumped on every ingested movie/episode record.
	 *
	 * A user is "syncing" while the backfill window is open AND either we're
	 * still within the initial grace period waiting for the first record, or
	 * records are still arriving (the gap since the last one is under the
	 * debounce). The whole thing is hard-capped by a max window so a stalled or
	 * genuinely-empty repo can never be stuck showing "syncing" forever.
	 */
	async getSyncStatus(userDid: string): Promise<{
		isSyncing: boolean;
		trackedMovieCount: number;
		trackedEpisodeCount: number;
		backfillStartedAt: Date | null;
		lastIngestAt: Date | null;
	}> {
		// No first record within this window of opening backfill ⇒ assume the repo
		// has nothing to backfill (or Tab never delivered) and stop syncing.
		const INITIAL_GRACE_MS = 20_000;
		// No new record within this gap ⇒ the stream has gone quiet, treat caught up.
		const QUIET_GAP_MS = 8_000;
		// Absolute ceiling so a slow/stalled backfill can't pin the indicator on.
		const MAX_WINDOW_MS = 120_000;

		const [user, trackedMovieCount, trackedEpisodeCount] = await Promise.all([
			this.prisma.user.findUnique({
				where: { did: userDid },
				select: { backfillStartedAt: true, lastIngestAt: true },
			}),
			this.prisma.trackedMovie.count({ where: { userDid } }),
			this.prisma.trackedEpisode.count({ where: { userDid } }),
		]);

		const backfillStartedAt = user?.backfillStartedAt ?? null;
		const lastIngestAt = user?.lastIngestAt ?? null;

		let isSyncing = false;
		if (backfillStartedAt) {
			const now = Date.now();
			const sinceStart = now - backfillStartedAt.getTime();
			if (sinceStart < MAX_WINDOW_MS) {
				isSyncing = lastIngestAt
					? now - lastIngestAt.getTime() < QUIET_GAP_MS
					: sinceStart < INITIAL_GRACE_MS;
			}
		}

		return {
			isSyncing,
			trackedMovieCount,
			trackedEpisodeCount,
			backfillStartedAt,
			lastIngestAt,
		};
	}
}

/** Settings accept any string, and an invalid zone must not fail the Shelf read. */
function shelfTimezone(timezone?: string): string {
	if (!timezone) return "UTC";
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone });
		return timezone;
	} catch {
		return "UTC";
	}
}

function buildTrailingDayKeys(
	timeZone: string,
	dayCount: number,
	now: Date = new Date(),
) {
	const { year, month, day } = getDatePartsInTimeZone(now, timeZone);
	const today = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));

	return Array.from({ length: dayCount }, (_, index) => {
		const date = new Date(today);
		date.setUTCDate(today.getUTCDate() - (dayCount - 1 - index));
		return formatUtcDateKey(date);
	});
}

function getDatePartsInTimeZone(date: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(date);

	return {
		year: Number(parts.find((part) => part.type === "year")?.value),
		month: Number(parts.find((part) => part.type === "month")?.value),
		day: Number(parts.find((part) => part.type === "day")?.value),
	};
}

function formatUtcDateKey(date: Date) {
	return [
		String(date.getUTCFullYear()),
		String(date.getUTCMonth() + 1).padStart(2, "0"),
		String(date.getUTCDate()).padStart(2, "0"),
	].join("-");
}
