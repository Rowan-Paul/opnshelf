import { instantOf, isTimeZone } from "../common/time";
import { buildWatchRecap, type Watch } from "../notifications/watch-recap";
import type {
	YearInReviewDto,
	YearInReviewHighlightDto,
	YearInReviewHoursDto,
	YearInReviewMonthDto,
	YearInReviewTopTitleDto,
	YearInReviewTitleDto,
} from "./year-in-review.dto";

const TOP_TITLES = 5;
/** A page shows a month as single cases; an import can hold hundreds. */
const MONTH_TITLES = 24;

const NOON = Temporal.PlainTime.from("12:00");

/**
 * Integrations and transfers store a date without a time as noon exactly
 * (ADR 0056). Counting those would make lunch everyone's favourite hour.
 */
export function buildYearInReviewHours(
	watchedDates: Date[],
	timeZone: string,
): YearInReviewHoursDto {
	const hourWatches = Array<number>(24).fill(0);
	let untimedWatches = 0;
	for (const date of watchedDates) {
		const time = instantOf(date).toZonedDateTimeISO(timeZone).toPlainTime();
		if (time.equals(NOON)) untimedWatches++;
		else hourWatches[time.hour]++;
	}
	return { hourWatches, untimedWatches };
}

/** `watches` holds only the year's own Watches; `ratings` is keyed by movie id. */
export function buildYearInReview(
	year: number,
	watches: Watch[],
	ratings: ReadonlyMap<string, number>,
	timezone: string,
): Omit<YearInReviewDto, "years" | "utcYearWatches"> {
	const timeZone = isTimeZone(timezone) ? timezone : "UTC";
	const { recap, items } = buildWatchRecap(watches, timeZone, Infinity);
	const all = items.map(
		(item): YearInReviewTitleDto => ({
			mediaId: item.mediaId,
			mediaType: item.mediaType,
			title: item.title,
			posterPath: item.posterPath,
			path: item.path,
			watchCount: item.watchCount ?? 0,
			rating:
				item.mediaType === "movie" ? (ratings.get(item.mediaId) ?? null) : null,
		}),
	);
	const titles = (mediaType: "movie" | "show") =>
		all.filter((item) => item.mediaType === mediaType);

	const dayOf = (instant: Temporal.Instant) =>
		instant.toZonedDateTimeISO(timeZone).toPlainDate();
	const highlight = (
		watch: (typeof recap)["firstWatch"],
	): YearInReviewHighlightDto | null =>
		watch && {
			title: watch.title,
			path: watch.path,
			posterPath:
				items.find(
					({ path }) =>
						watch.path === path || watch.path.startsWith(`${path}/`),
				)?.posterPath ?? null,
			date: dayOf(Temporal.Instant.from(watch.watchedAt)).toString(),
		};

	const countsByDay = new Map<string, number>();
	const weekdayWatches = Array<number>(7).fill(0);
	const byMonth = new Map<number, Map<string, number>>();
	const dated = watches
		.flatMap(({ watchedDate, mediaType, mediaId }) =>
			watchedDate
				? [{ at: instantOf(watchedDate), key: `${mediaType}:${mediaId}` }]
				: [],
		)
		.sort((a, b) => Temporal.Instant.compare(a.at, b.at));
	for (const { at, key } of dated) {
		const day = dayOf(at);
		countsByDay.set(day.toString(), (countsByDay.get(day.toString()) ?? 0) + 1);
		weekdayWatches[day.dayOfWeek - 1]++;
		const counts = byMonth.get(day.month) ?? new Map<string, number>();
		byMonth.set(day.month, counts.set(key, (counts.get(key) ?? 0) + 1));
	}
	const byKey = new Map(
		all.map((item) => [`${item.mediaType}:${item.mediaId}`, item]),
	);
	const months = [...byMonth].map(([month, counts]): YearInReviewMonthDto => {
		const kept = new Set(
			[...counts]
				.sort(([, a], [, b]) => b - a)
				.slice(0, MONTH_TITLES)
				.map(([key]) => key),
		);
		return {
			month,
			watches: [...counts.values()].reduce((sum, count) => sum + count, 0),
			titleCount: counts.size,
			titles: [...counts].flatMap(([key, watchCount]) => {
				const title = kept.has(key) && byKey.get(key);
				return title ? [{ ...title, watchCount }] : [];
			}),
		};
	});

	let busiestDay: YearInReviewDto["busiestDay"] = null;
	let longestStreak = 0;
	let longestStreakStart: string | null = null;
	let streak = 0;
	let previous: Temporal.PlainDate | undefined;
	for (const [date, count] of [...countsByDay].sort(([a], [b]) =>
		a < b ? -1 : 1,
	)) {
		const day = Temporal.PlainDate.from(date);
		streak = previous?.add({ days: 1 }).equals(day) ? streak + 1 : 1;
		if (streak > longestStreak) {
			longestStreak = streak;
			longestStreakStart = day.subtract({ days: streak - 1 }).toString();
		}
		previous = day;
		if (!busiestDay || count > busiestDay.count) busiestDay = { date, count };
	}

	const shows = titles("show");
	const withDates = (title: YearInReviewTitleDto): YearInReviewTopTitleDto => {
		const days = dated
			.filter(({ key }) => key === `${title.mediaType}:${title.mediaId}`)
			.map(({ at }) => dayOf(at));
		const monthWatches = Array<number>(12).fill(0);
		for (const { month } of days) monthWatches[month - 1]++;
		return {
			...title,
			firstDate: days[0].toString(),
			lastDate: days[days.length - 1].toString(),
			monthWatches,
		};
	};
	return {
		year,
		movieWatches: recap.movieWatches,
		episodeWatches: recap.episodeWatches,
		showCount: shows.length,
		activeDays: countsByDay.size,
		longestStreak,
		longestStreakStart,
		busiestDay,
		months,
		weekdayWatches,
		topShows: shows.slice(0, TOP_TITLES).map(withDates),
		// Most movies are watched once, so Watches alone would rank by recency.
		// The sort is stable: equal ratings keep the recap's order.
		topMovies: titles("movie")
			.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
			.slice(0, TOP_TITLES)
			.map(withDates),
		firstWatch: highlight(recap.firstWatch),
		lastWatch: highlight(recap.lastWatch),
	};
}
