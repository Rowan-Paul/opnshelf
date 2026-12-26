import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	clampPage,
	clampPageSize,
	getPaginationMeta,
	type PaginatedResult,
} from "../common/pagination";
import { dbNow, instantOf, isTimeZone, nowMs } from "../common/time";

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
		const localDay = (instant: Prisma.Sql) =>
			Prisma.sql`(${instant} AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`;
		const byDay = !!owner && groupEpisodes === "day";
		const withDayCounts = includeDayCounts && !!owner;
		const episodeDay = localDay(Prisma.sql`te."watchedDate"`);
		const sameDay = byDay
			? Prisma.sql`AND ${episodeDay} IS NOT DISTINCT FROM ${localDay(Prisma.sql`anchor."watchedDate"`)}`
			: Prisma.empty;
		const episodeFilter = preview
			? Prisma.sql`AND EXISTS (
				SELECT 1 FROM "TrackedEpisode" anchor WHERE anchor.id = ${episodeGroupId.replace(/^episode:/, "")}
				AND anchor."userDid" = te."userDid" AND anchor."showId" = te."showId" ${sameDay}
				)`
			: searchTerm
				? Prisma.sql`AND te."showId" IN (SELECT "showId" FROM "Show" WHERE title ILIKE ${`%${searchTerm}%`})`
				: Prisma.empty;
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
						Prisma.sql`SELECT COUNT(*)::int AS total FROM (
							SELECT 1 FROM "TrackedEpisode" te
							WHERE te."userDid" = ${userDid} ${episodeFilter}
							GROUP BY te."showId" ${byDay ? Prisma.sql`, ${episodeDay}` : Prisma.empty}
						) grouped`,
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
		const total = trackedMovieCount + trackedEpisodeCount;
		const pagination = getPaginationMeta(total, requestedPage, safePageSize);
		const currentPage = pagination.page;
		const offset = (currentPage - 1) * safePageSize;

		const movieSearchCondition = searchTerm
			? Prisma.sql`AND tm."movieId" IN (SELECT "movieId" FROM "Movie" WHERE title ILIKE ${`%${searchTerm}%`})`
			: Prisma.empty;
		const noDay = Prisma.sql`NULL::date`;

		// Every entry of the filtered Shelf, holding only what ordering, day counts and
		// the later joins need. Catalogue text is joined once the page is known.
		const movieEntries = Prisma.sql`
			SELECT
				'movie:' || tm.id AS "trackedId", 'movie' AS "type",
				tm."watchedDate" AS "watchedDate", tm."createdAt" AS "createdAt",
				tm."movieId" AS "movieId", NULL::text AS "showId",
				NULL::integer AS "seasonNumber", NULL::integer AS "episodeNumber",
				${withDayCounts ? localDay(Prisma.sql`tm."watchedDate"`) : noDay} AS "localDay"
			FROM "TrackedMovie" tm
			WHERE tm."userDid" = ${userDid} ${movieSearchCondition}`;
		const episodeEntries = grouped
			? Prisma.sql`
			SELECT
				NULL::text AS "trackedId", 'episode' AS "type",
				MAX(te."watchedDate") AS "watchedDate", NULL::timestamp AS "createdAt",
				NULL::text AS "movieId", te."showId" AS "showId",
				NULL::integer AS "seasonNumber", NULL::integer AS "episodeNumber",
				${byDay ? episodeDay : withDayCounts ? localDay(Prisma.sql`MAX(te."watchedDate")`) : noDay} AS "localDay"
			FROM "TrackedEpisode" te
			WHERE te."userDid" = ${userDid} ${episodeFilter}
			GROUP BY te."showId" ${byDay ? Prisma.sql`, "localDay"` : Prisma.empty}`
			: Prisma.sql`
			SELECT
				'episode:' || te.id AS "trackedId", 'episode' AS "type",
				te."watchedDate" AS "watchedDate", te."createdAt" AS "createdAt",
				NULL::text AS "movieId", te."showId" AS "showId",
				te."seasonNumber" AS "seasonNumber", te."episodeNumber" AS "episodeNumber",
				${withDayCounts ? episodeDay : noDay} AS "localDay"
			FROM "TrackedEpisode" te
			WHERE te."userDid" = ${userDid} ${episodeFilter}`;
		const entries =
			type === "movie"
				? movieEntries
				: type === "episode"
					? episodeEntries
					: Prisma.sql`${movieEntries} UNION ALL ${episodeEntries}`;

		// A group's position follows its latest Watch, whose tie-breakers are unknown until
		// that Watch is found. Find it only for groups dated up to the end of this page;
		// WITH TIES keeps every entry that the tie-breakers could still move onto the page.
		// Reading those groups' Watches by date instead of joining them to the groups costs
		// one pass and one sort, however wrong PostgreSQL's row estimates are. The filter may
		// let in groups past the page, but never part of a group: only its latest Watch
		// counts, so newest first may skip older Watches and oldest first whole days.
		const groupKey = byDay
			? Prisma.sql`te."showId", "localDay"`
			: Prisma.sql`te."showId"`;
		const upToPage =
			sortOrder === "desc"
				? Prisma.sql`te."watchedDate" >= (SELECT MIN("watchedDate") FROM nearest WHERE "type" = 'episode')`
				: byDay
					? Prisma.sql`${episodeDay} <= (SELECT MAX("localDay") FROM nearest WHERE "type" = 'episode')`
					: Prisma.sql`EXISTS (SELECT 1 FROM nearest WHERE "type" = 'episode')`;
		// IS TRUE keeps this from becoming a second join to Show: PostgreSQL reads the
		// matching Shows once and hashes them, as long as they fit in its working memory.
		const inSearch = searchTerm
			? Prisma.sql`AND (te."showId" IN (SELECT "showId" FROM "Show" WHERE title ILIKE ${`%${searchTerm}%`})) IS TRUE`
			: Prisma.empty;
		const candidates = grouped
			? Prisma.sql`, nearest AS MATERIALIZED (
				SELECT * FROM entries
				ORDER BY "watchedDate" ${sortDirection} NULLS LAST
				FETCH FIRST (${offset + safePageSize}) ROWS WITH TIES
			), candidates AS (
				SELECT * FROM nearest WHERE "type" = 'movie'
				UNION ALL
				(SELECT DISTINCT ON (${groupKey})
					'episode:' || te.id, 'episode', te."watchedDate", te."createdAt",
					NULL::text, te."showId", te."seasonNumber", te."episodeNumber",
					${byDay || withDayCounts ? episodeDay : noDay} AS "localDay"
				FROM "TrackedEpisode" te
				WHERE te."userDid" = ${userDid} ${inSearch} AND (
					${upToPage} OR EXISTS (
						SELECT 1 FROM nearest WHERE "type" = 'episode' AND "watchedDate" IS NULL
					)
				)
				ORDER BY ${groupKey}, te."watchedDate" DESC NULLS LAST, te."createdAt" DESC, te.id DESC)
			)`
			: Prisma.empty;
		// Counts each show on the page once. Joining Watches to every group instead would
		// reread a long-running show for each of its days.
		const groupCounts = grouped
			? Prisma.sql`, group_counts AS MATERIALIZED (
				SELECT te."showId", ${byDay ? episodeDay : noDay} AS "localDay",
					COUNT(DISTINCT (te."seasonNumber", te."episodeNumber"))::int AS "groupedEpisodes",
					COUNT(*)::int AS "groupedWatches"
				FROM "TrackedEpisode" te
				WHERE te."userDid" = ${userDid}
					AND te."showId" IN (SELECT "showId" FROM page WHERE type = 'episode')
				GROUP BY te."showId", "localDay"
			)`
			: Prisma.empty;
		// Day totals cover every filtered entry, not just this page. Undated Watches share one.
		const dayCounts = withDayCounts
			? Prisma.sql`, day_counts AS MATERIALIZED (
				SELECT "localDay", COUNT(*)::int AS "dayCount" FROM entries
				WHERE "localDay" IN (SELECT "localDay" FROM page) OR "localDay" IS NULL
				GROUP BY "localDay"
			)`
			: Prisma.empty;
		// The counts are MATERIALIZED so that they are computed once, not once per page
		// row, when PostgreSQL expects fewer Watches than there are.
		const shelfOrder = Prisma.sql`
			shelf."watchedDate" IS NULL ASC,
			shelf."watchedDate" ${sortDirection} NULLS LAST,
			shelf."createdAt" ${sortDirection},
			shelf."type" ${sortDirection},
			shelf."trackedId" ${sortDirection}`;

		const rows =
			total === 0
				? []
				: await this.prisma.$queryRaw<RawShelfRow[]>(Prisma.sql`
					WITH entries AS (${entries}) ${candidates}, page AS MATERIALIZED (
						SELECT * FROM ${grouped ? Prisma.sql`candidates` : Prisma.sql`entries`} shelf
						ORDER BY ${shelfOrder}
						OFFSET ${offset} LIMIT ${safePageSize}
					) ${groupCounts} ${dayCounts}, movie_counts AS MATERIALIZED (
						SELECT tm."movieId", COUNT(*) AS count
						FROM "TrackedMovie" tm
						WHERE tm."userDid" = ${userDid}
							AND tm."movieId" IN (SELECT "movieId" FROM page WHERE type = 'movie')
						GROUP BY tm."movieId"
					), episode_counts AS MATERIALIZED (
						SELECT te."showId", te."seasonNumber", te."episodeNumber", COUNT(*) AS count
						FROM "TrackedEpisode" te
						WHERE te."userDid" = ${userDid}
							AND (te."showId", te."seasonNumber", te."episodeNumber") IN (
								SELECT "showId", "seasonNumber", "episodeNumber" FROM page WHERE type = 'episode'
							)
						GROUP BY te."showId", te."seasonNumber", te."episodeNumber"
					)
					SELECT
						shelf."trackedId",
						${grouped ? Prisma.sql`gc."groupedEpisodes", gc."groupedWatches"` : Prisma.sql`NULL::int AS "groupedEpisodes", NULL::int AS "groupedWatches"`},
						${withDayCounts ? Prisma.sql`dc."dayCount"` : Prisma.sql`NULL::int AS "dayCount"`},
						${withDayCounts ? Prisma.sql`to_char(shelf."localDay", 'YYYY-MM-DD')` : Prisma.sql`NULL::text`} AS "dayKey",
						shelf."type",
						shelf."watchedDate",
						shelf."createdAt",
						CASE WHEN shelf.type = 'movie' THEN mc.count ELSE ec.count END AS "watchCount",
						CASE WHEN shelf.type = 'movie' THEN m.colors ELSE s.colors END AS "colors",
						shelf."movieId",
						shelf."showId",
						CASE WHEN shelf.type = 'movie' THEN m.title ELSE s.title END AS "title",
						CASE WHEN shelf.type = 'movie' THEN m."posterPath" ELSE s."posterPath" END AS "posterPath",
						CASE WHEN shelf.type = 'movie' THEN m."backdropPath" ELSE s."backdropPath" END AS "backdropPath",
						ep."stillPath",
						m."releaseYear",
						m."releaseDate",
						shelf."seasonNumber",
						shelf."episodeNumber",
						ep.name AS "episodeName",
						s."firstAirYear",
						s."firstAirDate",
						CASE WHEN shelf.type = 'movie' THEN m.overview ELSE ep.overview END AS "overview"
					FROM page shelf
						LEFT JOIN "Movie" m ON m."movieId" = shelf."movieId"
						LEFT JOIN "Show" s ON s."showId" = shelf."showId"
						LEFT JOIN "Episode" ep ON ep."showId" = shelf."showId"
							AND ep."seasonNumber" = shelf."seasonNumber"
							AND ep."episodeNumber" = shelf."episodeNumber"
						LEFT JOIN movie_counts mc ON mc."movieId" = shelf."movieId"
						LEFT JOIN episode_counts ec ON ec."showId" = shelf."showId"
							AND ec."seasonNumber" = shelf."seasonNumber"
							AND ec."episodeNumber" = shelf."episodeNumber"
						${
							grouped
								? Prisma.sql`LEFT JOIN group_counts gc ON gc."showId" = shelf."showId"
							${byDay ? Prisma.sql`AND gc."localDay" IS NOT DISTINCT FROM shelf."localDay"` : Prisma.empty}`
								: Prisma.empty
						}
						${withDayCounts ? Prisma.sql`LEFT JOIN day_counts dc ON dc."localDay" IS NOT DISTINCT FROM shelf."localDay"` : Prisma.empty}
					ORDER BY ${shelfOrder}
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
			const now = nowMs();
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
	return timezone && isTimeZone(timezone) ? timezone : "UTC";
}

function buildTrailingDayKeys(
	timeZone: string,
	dayCount: number,
	now: Date = dbNow(),
) {
	const today = instantOf(now).toZonedDateTimeISO(timeZone).toPlainDate();

	return Array.from({ length: dayCount }, (_, index) =>
		today.subtract({ days: dayCount - 1 - index }).toString(),
	);
}
