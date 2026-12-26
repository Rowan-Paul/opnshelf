import { Injectable, NotFoundException } from "@nestjs/common";
import { dbDate } from "../common/time";
import { Prisma } from "../generated/client";
import { mediaPath } from "../notifications/notification-media-path";
import { PrismaService } from "../prisma/prisma.service";
import { publicWatchOwnerSql } from "../privacy/watch-access";
import type {
	YearOnOpnshelfDto,
	YearOnOpnshelfTitleDto,
} from "./year-in-review.dto";
import { FIRST_YEAR } from "./year-in-review.service";

const CACHE_MS = 10 * 60 * 1000;

type TitleRow = Omit<YearOnOpnshelfTitleDto, "path" | "mediaType">;

/**
 * One calendar year over every public Watch. Private Watches are left out of
 * the totals too: a total that held them would give them away once the public
 * Shelves are subtracted from it (ADR 0063).
 */
@Injectable()
export class YearOnOpnshelfService {
	private readonly cache = new Map<
		number,
		{ expiresAt: number; result: Promise<YearOnOpnshelfDto> }
	>();

	constructor(private readonly prisma: PrismaService) {}

	async getYear(year: number): Promise<YearOnOpnshelfDto> {
		// The first timezone to reach New Year decides when a year exists.
		const newestYear = Temporal.Now.plainDateISO("Pacific/Kiritimati").year;
		if (year < FIRST_YEAR || year > newestYear)
			throw new NotFoundException("This year has not started");

		const now = Temporal.Now.instant().epochMilliseconds;
		const cached = this.cache.get(year);
		if (cached && cached.expiresAt > now) return cached.result;
		const result = this.read(year);
		this.cache.set(year, { expiresAt: now + CACHE_MS, result });
		result.catch(() => this.cache.delete(year));
		return result;
	}

	private async read(year: number): Promise<YearOnOpnshelfDto> {
		const startOf = (y: number) =>
			dbDate(
				Temporal.PlainDate.from({ year: y, month: 1, day: 1 }).toZonedDateTime(
					"UTC",
				),
			);
		const inYear = Prisma.sql`w."status" = 'watched'
			AND w."watchedDate" >= ${startOf(year)} AND w."watchedDate" < ${startOf(year + 1)}
			AND ${publicWatchOwnerSql(Prisma.sql`w."userDid"`)}`;
		const [[totals], shows, movies] = await Promise.all([
			this.prisma.$queryRaw<
				Omit<YearOnOpnshelfDto, "year" | "topShows" | "topMovies">[]
			>(Prisma.sql`
				SELECT COUNT(DISTINCT "userDid")::integer AS watchers,
					COUNT(*) FILTER (WHERE type = 'movie')::integer AS "movieWatches",
					COUNT(*) FILTER (WHERE type = 'show')::integer AS "episodeWatches",
					COUNT(DISTINCT (type, id))::integer AS "titleCount"
				FROM (
					SELECT 'movie' AS type, w."movieId" AS id, w."userDid" FROM "TrackedMovie" w WHERE ${inYear}
					UNION ALL
					SELECT 'show', w."showId", w."userDid" FROM "TrackedEpisode" w WHERE ${inYear}
				) watches
			`),
			this.prisma.$queryRaw<TitleRow[]>(Prisma.sql`
				SELECT t."showId" AS "mediaId", t."title", t."posterPath",
					COUNT(DISTINCT w."userDid")::integer AS watchers
				FROM "TrackedEpisode" w JOIN "Show" t ON t."showId" = w."showId"
				WHERE ${inYear}
				GROUP BY t."showId"
				HAVING COUNT(DISTINCT w."userDid") > 1
				ORDER BY watchers DESC, COUNT(*) DESC, t."showId"
				LIMIT 3
			`),
			this.prisma.$queryRaw<TitleRow[]>(Prisma.sql`
				SELECT t."movieId" AS "mediaId", t."title", t."posterPath",
					COUNT(DISTINCT w."userDid")::integer AS watchers
				FROM "TrackedMovie" w JOIN "Movie" t ON t."movieId" = w."movieId"
				WHERE ${inYear}
				GROUP BY t."movieId"
				HAVING COUNT(DISTINCT w."userDid") > 1
				ORDER BY watchers DESC, COUNT(*) DESC, t."movieId"
				LIMIT 3
			`),
		]);
		const titles = (rows: TitleRow[], mediaType: "movie" | "show") =>
			rows.map((row) => ({
				...row,
				mediaType,
				path: mediaPath(
					mediaType === "movie" ? "movies" : "shows",
					row.mediaId,
					row.title,
				),
			}));
		return {
			year,
			...totals,
			topShows: titles(shows, "show"),
			topMovies: titles(movies, "movie"),
		};
	}
}
