import { instantOf, isTimeZone } from "../common/time";
import { buildWatchRecap, type Watch } from "../notifications/watch-recap";
import type {
	YearInReviewDto,
	YearInReviewHighlightDto,
	YearInReviewTitleDto,
} from "./year-in-review.dto";

const TOP_TITLES = 5;

/** `watches` holds only the year's own Watches; `ratings` is keyed by movie id. */
export function buildYearInReview(
	year: number,
	watches: Watch[],
	ratings: ReadonlyMap<string, number>,
	timezone: string,
): Omit<YearInReviewDto, "years"> {
	const timeZone = isTimeZone(timezone) ? timezone : "UTC";
	const { recap, items } = buildWatchRecap(watches, timeZone, Infinity);
	const titles = (mediaType: "movie" | "show") =>
		items
			.filter((item) => item.mediaType === mediaType)
			.map(
				(item): YearInReviewTitleDto => ({
					mediaId: item.mediaId,
					mediaType,
					title: item.title,
					posterPath: item.posterPath,
					path: item.path,
					watchCount: item.watchCount ?? 0,
					rating:
						mediaType === "movie" ? (ratings.get(item.mediaId) ?? null) : null,
				}),
			);

	const dayOf = (instant: Temporal.Instant) =>
		instant.toZonedDateTimeISO(timeZone).toPlainDate();
	const highlight = (
		watch: (typeof recap)["firstWatch"],
	): YearInReviewHighlightDto | null =>
		watch && {
			title: watch.title,
			path: watch.path,
			date: dayOf(Temporal.Instant.from(watch.watchedAt)).toString(),
		};

	const countsByDay = new Map<string, number>();
	const monthlyWatches = Array<number>(12).fill(0);
	for (const { watchedDate } of watches) {
		if (!watchedDate) continue;
		const day = dayOf(instantOf(watchedDate));
		countsByDay.set(day.toString(), (countsByDay.get(day.toString()) ?? 0) + 1);
		monthlyWatches[day.month - 1]++;
	}

	let busiestDay: YearInReviewDto["busiestDay"] = null;
	let longestStreak = 0;
	let streak = 0;
	let previous: Temporal.PlainDate | undefined;
	for (const [date, count] of [...countsByDay].sort(([a], [b]) =>
		a < b ? -1 : 1,
	)) {
		const day = Temporal.PlainDate.from(date);
		streak = previous?.add({ days: 1 }).equals(day) ? streak + 1 : 1;
		longestStreak = Math.max(longestStreak, streak);
		previous = day;
		if (!busiestDay || count > busiestDay.count) busiestDay = { date, count };
	}

	const shows = titles("show");
	return {
		year,
		movieWatches: recap.movieWatches,
		episodeWatches: recap.episodeWatches,
		showCount: shows.length,
		activeDays: countsByDay.size,
		longestStreak,
		busiestDay,
		monthlyWatches,
		topShows: shows.slice(0, TOP_TITLES),
		// Most movies are watched once, so Watches alone would rank by recency.
		// The sort is stable: equal ratings keep the recap's order.
		topMovies: titles("movie")
			.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
			.slice(0, TOP_TITLES),
		firstWatch: highlight(recap.firstWatch),
		lastWatch: highlight(recap.lastWatch),
	};
}
