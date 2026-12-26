import { publicWatchOwnerSql } from "../privacy/watch-access";
import { Prisma } from "../generated/client";

/**
 * Raw SQL for the Activity Feed and the followed-watchers summaries.
 *
 * An Activity is a projection over Watches (TrackedMovie / TrackedEpisode with
 * a watched date) and Reviews, so the feed is a UNION ALL over those tables
 * rather than a stored entity. Every value is bound through `Prisma.sql`
 * (`Prisma.join` for the DID list); nothing is interpolated as raw text.
 */

function joinDids(followedDids: string[]) {
	return Prisma.join(followedDids.map((did) => Prisma.sql`${did}`));
}

/** Where a page of grouped Activities sits, found without reading any details. */
export type ActivityWindow = {
	total: number;
	/** `activityAt` of the first and last Activity on the page. */
	newest: Date | null;
	oldest: Date | null;
	/** Activities newer than `newest`, all of them on earlier pages. */
	skipped: number;
};

// The three sources of an Activity, with the filters that decide who sees it.
function followedMovieWatches(followedDids: string[]): Prisma.Sql {
	return Prisma.sql`"TrackedMovie" tm
		WHERE tm."userDid" IN (${joinDids(followedDids)}) AND ${publicWatchOwnerSql(Prisma.sql`tm."userDid"`)}
			AND tm."watchedDate" IS NOT NULL`;
}

function followedEpisodeWatches(followedDids: string[]): Prisma.Sql {
	return Prisma.sql`"TrackedEpisode" te
		WHERE te."userDid" IN (${joinDids(followedDids)}) AND ${publicWatchOwnerSql(Prisma.sql`te."userDid"`)}
			AND te."watchedDate" IS NOT NULL`;
}

function followedReviews(followedDids: string[]): Prisma.Sql {
	return Prisma.sql`"Review" r
		WHERE r."userDid" IN (${joinDids(followedDids)})`;
}

/** The viewer's calendar day of an episode Watch. */
function watchDay(timezone: string): Prisma.Sql {
	return Prisma.sql`(te."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date`;
}

const newestFirst = Prisma.sql`"activityAt" DESC, "createdAt" DESC, type DESC, id DESC`;

/**
 * Joins titles, artwork, Reviews and Ratings onto a `page` CTE that holds the
 * chosen rows as (type, "rowId", "groupId"). Only those rows are looked up.
 */
const pageDetails = Prisma.sql`
	SELECT * FROM (
		SELECT
			page."groupId",
			tm."userDid" AS "actorDid",
			'movie:' || tm.id AS id,
			'movie' AS type,
			tm."watchedDate" AS "activityAt",
			tm."watchedDate",
			tm."createdAt",
			tm."movieId",
			m.title,
			NULL::text AS "showId",
			NULL::text AS "showTitle",
			NULL::integer AS "seasonNumber",
			NULL::integer AS "episodeNumber",
			NULL::text AS "episodeName",
			NULL::text AS "episodeOverview",
			NULL::text AS "stillPath",
			m."posterPath",
			m."backdropPath",
			m."releaseYear",
			NULL::integer AS "firstAirYear",
			m.overview,
			NULL::integer AS rating,
			NULL::text AS "reviewContent",
			NULL::boolean AS "reviewSpoiler",
			NULL::text AS "reviewId"
		FROM page
		INNER JOIN "TrackedMovie" tm ON tm.id = page."rowId"
		INNER JOIN "Movie" m ON m."movieId" = tm."movieId"
		WHERE page.type = 'movie'

		UNION ALL

		SELECT
			page."groupId",
			te."userDid" AS "actorDid",
			'episode:' || te.id AS id,
			'episode' AS type,
			te."watchedDate" AS "activityAt",
			te."watchedDate",
			te."createdAt",
			NULL::text AS "movieId",
			NULL::text AS title,
			te."showId",
			s.title AS "showTitle",
			te."seasonNumber",
			te."episodeNumber",
			e.name AS "episodeName",
			e.overview AS "episodeOverview",
			e."stillPath",
			s."posterPath",
			s."backdropPath",
			NULL::integer AS "releaseYear",
			s."firstAirYear",
			s.overview,
			NULL::integer AS rating,
			NULL::text AS "reviewContent",
			NULL::boolean AS "reviewSpoiler",
			NULL::text AS "reviewId"
		FROM page
		INNER JOIN "TrackedEpisode" te ON te.id = page."rowId"
		INNER JOIN "Show" s ON s."showId" = te."showId"
		LEFT JOIN "Episode" e ON e."showId" = te."showId"
			AND e."seasonNumber" = te."seasonNumber"
			AND e."episodeNumber" = te."episodeNumber"
		WHERE page.type = 'episode'

		UNION ALL

		SELECT
			page."groupId",
			r."userDid" AS "actorDid",
			'review:' || r.id AS id,
			'review' AS type,
			r."createdAt" AS "activityAt",
			NULL::timestamp AS "watchedDate",
			r."createdAt",
			CASE WHEN r."mediaType" = 'movie' THEN r."mediaId" ELSE NULL::text END AS "movieId",
			COALESCE(m.title, s.title) AS title,
			CASE WHEN r."mediaType" != 'movie' THEN r."mediaId" ELSE NULL::text END AS "showId",
			s.title AS "showTitle",
			CASE WHEN r."mediaType" IN ('season', 'episode') THEN r."seasonNumber" ELSE NULL::integer END AS "seasonNumber",
			CASE WHEN r."mediaType" = 'episode' THEN r."episodeNumber" ELSE NULL::integer END AS "episodeNumber",
			NULL::text AS "episodeName",
			NULL::text AS "episodeOverview",
			NULL::text AS "stillPath",
			COALESCE(m."posterPath", s."posterPath") AS "posterPath",
			COALESCE(m."backdropPath", s."backdropPath") AS "backdropPath",
			m."releaseYear",
			s."firstAirYear",
			COALESCE(m.overview, s.overview) AS overview,
			rt.rating,
			r.markdown AS "reviewContent",
			r.spoiler AS "reviewSpoiler",
			r.id AS "reviewId"
		FROM page
		INNER JOIN "Review" r ON r.id = page."rowId"
		LEFT JOIN "Movie" m ON m."movieId" = r."mediaId" AND r."mediaType" = 'movie'
		LEFT JOIN "Show" s ON s."showId" = r."mediaId" AND r."mediaType" != 'movie'
		LEFT JOIN "Rating" rt ON rt."userDid" = r."userDid"
			AND rt."mediaType" = r."mediaType"
			AND rt."mediaId" = r."mediaId"
			AND rt."seasonNumber" = r."seasonNumber"
			AND rt."episodeNumber" = r."episodeNumber"
		WHERE page.type = 'review'
	) activity
	ORDER BY ${newestFirst}`;

export function followedActivityFeedQuery(
	followedDids: string[],
	offset: number,
	limit: number,
): Prisma.Sql {
	return Prisma.sql`
		WITH keys AS (
			SELECT 'movie' AS type, tm.id AS "rowId", 'movie:' || tm.id AS id,
				tm."watchedDate" AS "activityAt", tm."createdAt"
			FROM ${followedMovieWatches(followedDids)}
			UNION ALL
			SELECT 'episode', te.id, 'episode:' || te.id, te."watchedDate", te."createdAt"
			FROM ${followedEpisodeWatches(followedDids)}
			UNION ALL
			SELECT 'review', r.id, 'review:' || r.id, r."createdAt", r."createdAt"
			FROM ${followedReviews(followedDids)}
		), page AS MATERIALIZED (
			SELECT type, "rowId", NULL::text AS "groupId" FROM keys
			ORDER BY ${newestFirst}
			OFFSET ${offset} LIMIT ${limit}
		)
		${pageDetails}`;
}

/**
 * Counts every grouped Activity and finds the time range of one page. An
 * offset past the end moves to the last page, as `getPaginationMeta` does.
 */
export function followedActivityWindowQuery(
	followedDids: string[],
	offset: number,
	limit: number,
	timezone: string,
): Prisma.Sql {
	return Prisma.sql`
		WITH heads AS MATERIALIZED (
			SELECT MAX(te."watchedDate") AS "activityAt"
			FROM ${followedEpisodeWatches(followedDids)}
			GROUP BY te."userDid", te."showId", ${watchDay(timezone)}
			UNION ALL
			SELECT tm."watchedDate" FROM ${followedMovieWatches(followedDids)}
			UNION ALL
			SELECT r."createdAt" FROM ${followedReviews(followedDids)}
		), counted AS (
			SELECT COUNT(*) AS total FROM heads
		), page AS (
			SELECT "activityAt" FROM heads
			ORDER BY "activityAt" DESC
			OFFSET (
				SELECT LEAST(${offset}::bigint, (GREATEST(total, 1) - 1) / ${limit}::bigint * ${limit}::bigint)
				FROM counted
			) LIMIT ${limit}
		), bounds AS (
			SELECT MAX("activityAt") AS newest, MIN("activityAt") AS oldest FROM page
		)
		SELECT counted.total::integer AS total, bounds.newest, bounds.oldest,
			(SELECT COUNT(*) FROM heads WHERE "activityAt" > bounds.newest)::integer AS skipped
		FROM counted, bounds`;
}

/**
 * One page of grouped Activities, read only from the range that
 * `followedActivityWindowQuery` found. `offset` counts from `newest`, because
 * Activities at the edges of the range can share a timestamp.
 */
export function followedActivityGroupsQuery(
	followedDids: string[],
	range: { newest: Date; oldest: Date },
	offset: number,
	limit: number,
	timezone: string,
): Prisma.Sql {
	const newest = Prisma.sql`${range.newest}::timestamp`;
	const oldest = Prisma.sql`${range.oldest}::timestamp`;
	// A bundle is placed by its newest Watch, but its other Watches can fall
	// outside the range. A local day never spans more than 48 hours (a zone that
	// crosses the date line repeats a day), so two days either side holds them all.
	return Prisma.sql`
		WITH keys AS MATERIALIZED (
			SELECT 'movie' AS type, tm.id AS "rowId", 'movie:' || tm.id AS id,
				tm."watchedDate" AS "activityAt", tm."createdAt", 'movie:' || tm.id AS "groupId"
			FROM ${followedMovieWatches(followedDids)}
				AND tm."watchedDate" BETWEEN ${oldest} AND ${newest}
			UNION ALL
			SELECT 'episode', te.id, 'episode:' || te.id, te."watchedDate", te."createdAt",
				jsonb_build_array(te."userDid", te."showId", ${watchDay(timezone)})::text
			FROM ${followedEpisodeWatches(followedDids)}
				AND te."watchedDate" BETWEEN ${oldest} - INTERVAL '2 days' AND ${newest} + INTERVAL '2 days'
			UNION ALL
			SELECT 'review', r.id, 'review:' || r.id, r."createdAt", r."createdAt", 'review:' || r.id
			FROM ${followedReviews(followedDids)}
				AND r."createdAt" BETWEEN ${oldest} AND ${newest}
		), heads AS (
			SELECT DISTINCT ON ("groupId") * FROM keys
			ORDER BY "groupId", ${newestFirst}
		), groups AS (
			SELECT "groupId" FROM heads
			WHERE "activityAt" BETWEEN ${oldest} AND ${newest}
			ORDER BY ${newestFirst}
			OFFSET ${offset} LIMIT ${limit}
		), page AS MATERIALIZED (
			SELECT type, "rowId", "groupId" FROM keys INNER JOIN groups USING ("groupId")
		)
		${pageDetails}`;
}

export function movieWatchersQuery(
	followedDids: string[],
	movieId: string,
): Prisma.Sql {
	const followedDidValues = joinDids(followedDids);

	return Prisma.sql`
			SELECT
				watchers."actorDid",
				watchers."activityAt",
				watchers."createdAt"
			FROM (
				SELECT DISTINCT ON (tm."userDid")
					tm."userDid" AS "actorDid",
					COALESCE(tm."watchedDate", tm."createdAt") AS "activityAt",
					tm."createdAt"
				FROM "TrackedMovie" tm
				WHERE tm."userDid" IN (${followedDidValues}) AND ${publicWatchOwnerSql(Prisma.sql`tm."userDid"`)}
					AND tm."movieId" = ${movieId}
				ORDER BY
					tm."userDid",
					COALESCE(tm."watchedDate", tm."createdAt") DESC,
					tm."createdAt" DESC,
					tm.id DESC
			) watchers
			ORDER BY
				watchers."activityAt" DESC,
				watchers."createdAt" DESC,
				watchers."actorDid" ASC
		`;
}

export type ShowWatcherScope = {
	showId: string;
	seasonNumber?: number;
	episodeNumber?: number;
};

export function showWatchersQuery(
	followedDids: string[],
	scope: ShowWatcherScope,
): Prisma.Sql {
	const followedDidValues = joinDids(followedDids);
	const seasonCondition =
		typeof scope.seasonNumber === "number"
			? Prisma.sql` AND te."seasonNumber" = ${scope.seasonNumber}`
			: Prisma.empty;
	const episodeCondition =
		typeof scope.episodeNumber === "number"
			? Prisma.sql` AND te."episodeNumber" = ${scope.episodeNumber}`
			: Prisma.empty;

	return Prisma.sql`
			SELECT
				watchers."actorDid",
				watchers."activityAt",
				watchers."createdAt"
			FROM (
				SELECT DISTINCT ON (te."userDid")
					te."userDid" AS "actorDid",
					COALESCE(te."watchedDate", te."createdAt") AS "activityAt",
					te."createdAt"
				FROM "TrackedEpisode" te
				WHERE te."userDid" IN (${followedDidValues}) AND ${publicWatchOwnerSql(Prisma.sql`te."userDid"`)}
					AND te."showId" = ${scope.showId}
					${seasonCondition}
					${episodeCondition}
				ORDER BY
					te."userDid",
					COALESCE(te."watchedDate", te."createdAt") DESC,
					te."createdAt" DESC,
					te.id DESC
			) watchers
			ORDER BY
				watchers."activityAt" DESC,
				watchers."createdAt" DESC,
				watchers."actorDid" ASC
		`;
}
