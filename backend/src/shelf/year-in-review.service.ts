import { Injectable, NotFoundException } from "@nestjs/common";
import { dbDate, isTimeZone } from "../common/time";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import { buildYearInReview, buildYearInReviewHours } from "./year-in-review";
import type {
	YearInReviewDto,
	YearInReviewHoursDto,
} from "./year-in-review.dto";

/** Film's first year; also keeps the year inside what a PlainDate accepts. */
export const FIRST_YEAR = 1888;

@Injectable()
export class YearInReviewService {
	constructor(private readonly prisma: PrismaService) {}

	/** The User's timezone, and what selects their dated Watches of a year. */
	private async readYear(userDid: string, year: number) {
		const user = await this.prisma.user.findUnique({
			where: { did: userDid },
			select: { timezone: true },
		});
		if (!user) throw new NotFoundException("User not found");
		const timeZone = isTimeZone(user.timezone) ? user.timezone : "UTC";
		const currentYear = Temporal.Now.plainDateISO(timeZone).year;
		if (year < FIRST_YEAR || year > currentYear)
			throw new NotFoundException("This year has no Year in Review");

		const startOf = (y: number, zone: string) =>
			dbDate(
				Temporal.PlainDate.from({ year: y, month: 1, day: 1 }).toZonedDateTime(
					zone,
				),
			);
		const watchedIn = (zone: string) => ({
			userDid,
			status: "watched",
			watchedDate: { gte: startOf(year, zone), lt: startOf(year + 1, zone) },
		});
		return { timeZone, currentYear, watchedIn };
	}

	/** Only for the User: the time of day gives away a timezone and a routine. */
	async getHours(userDid: string, year: number): Promise<YearInReviewHoursDto> {
		const { timeZone, watchedIn } = await this.readYear(userDid, year);
		const where = watchedIn(timeZone);
		const select = { watchedDate: true };
		const watches = await Promise.all([
			this.prisma.trackedMovie.findMany({ where, select }),
			this.prisma.trackedEpisode.findMany({ where, select }),
		]);
		return buildYearInReviewHours(
			watches.flat().flatMap(({ watchedDate }) => watchedDate ?? []),
			timeZone,
		);
	}

	async getYearInReview(
		userDid: string,
		year: number,
	): Promise<YearInReviewDto> {
		const { timeZone, currentYear, watchedIn } = await this.readYear(
			userDid,
			year,
		);
		const where = watchedIn(timeZone);
		const utcWhere = watchedIn("UTC");
		const [movies, episodes, utcMovies, utcEpisodes, years] = await Promise.all(
			[
				this.prisma.trackedMovie.findMany({
					where,
					select: {
						watchedDate: true,
						movie: { select: { movieId: true, title: true, posterPath: true } },
					},
				}),
				this.prisma.trackedEpisode.findMany({
					where,
					select: {
						watchedDate: true,
						seasonNumber: true,
						episodeNumber: true,
						show: { select: { showId: true, title: true, posterPath: true } },
					},
				}),
				this.prisma.trackedMovie.count({ where: utcWhere }),
				this.prisma.trackedEpisode.count({ where: utcWhere }),
				this.prisma.$queryRaw<{ year: number }[]>(Prisma.sql`
				SELECT DISTINCT EXTRACT(YEAR FROM (w."watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}))::integer AS year
				FROM (
					SELECT "watchedDate" FROM "TrackedMovie"
					WHERE "userDid" = ${userDid} AND "status" = 'watched' AND "watchedDate" IS NOT NULL
					UNION ALL
					SELECT "watchedDate" FROM "TrackedEpisode"
					WHERE "userDid" = ${userDid} AND "status" = 'watched' AND "watchedDate" IS NOT NULL
				) w
				ORDER BY year DESC
			`),
			],
		);
		const ratings = await this.prisma.rating.findMany({
			where: {
				userDid,
				mediaType: "movie",
				mediaId: { in: [...new Set(movies.map((w) => w.movie.movieId))] },
			},
			select: { mediaId: true, rating: true },
		});

		return {
			...buildYearInReview(
				year,
				[
					...movies.map(({ movie, watchedDate }) => ({
						mediaId: movie.movieId,
						mediaType: "movie" as const,
						title: movie.title,
						posterPath: movie.posterPath,
						watchedDate,
					})),
					...episodes.map(({ show, ...watch }) => ({
						mediaId: show.showId,
						mediaType: "show" as const,
						title: show.title,
						posterPath: show.posterPath,
						...watch,
					})),
				],
				new Map(ratings.map((r) => [r.mediaId, r.rating])),
				timeZone,
			),
			utcYearWatches: utcMovies + utcEpisodes,
			years: years
				.map((row) => row.year)
				.filter((y) => y >= FIRST_YEAR && y <= currentYear),
		};
	}
}
