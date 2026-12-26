import type { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import type { YearInReviewDto } from "./generated/types.gen";

export function defaultReviewYear(
	today: Temporal.PlainDate = Temporal.Now.plainDateISO("UTC"),
): number {
	return today.month === 1 ? today.year - 1 : today.year;
}

export function recapYear(period: {
	periodStart: string;
	periodEnd: string;
}): number | undefined {
	const year = period.periodStart.slice(0, 4);
	return period.periodStart === `${year}-01-01` &&
		period.periodEnd === `${year}-12-31`
		? Number(year)
		: undefined;
}

export const yearInReviewPath = (handle: string, year: number): string =>
	`/profile/${encodeURIComponent(handle)}/year/${year}`;

export const yearInReviewCardPath = (handle: string, year: number): string =>
	`/api/og?${new URLSearchParams({ handle, year: String(year), format: "portrait" })}`;

const plural = (count: number, one: string) =>
	`${count} ${one}${count === 1 ? "" : "s"}`;

export const yearInReviewSummary = (
	review: Pick<YearInReviewDto, "movieWatches" | "episodeWatches">,
): string =>
	`${plural(review.movieWatches, "movie")} and ${plural(review.episodeWatches, "episode")}`;

export const yearInReviewStats = (
	review: YearInReviewDto,
): { label: string; value: string }[] => [
	{ label: "Movie Watches", value: String(review.movieWatches) },
	{ label: "Episode Watches", value: String(review.episodeWatches) },
	{ label: "Shows", value: String(review.showCount) },
	{ label: "Days with a Watch", value: String(review.activeDays) },
	{ label: "Longest streak", value: plural(review.longestStreak, "day") },
];

export function neighbouringReviewYears(
	review: Pick<YearInReviewDto, "year" | "years">,
): { previous?: number; next?: number } {
	return {
		previous: review.years.find((year) => year < review.year),
		next: review.years.filter((year) => year > review.year).at(-1),
	};
}

export const invalidateYearInReviewQueries = (queryClient: QueryClient) =>
	queryClient.invalidateQueries({
		predicate: ({ queryKey }) =>
			(queryKey[0] as { _id?: unknown } | undefined)?._id ===
			"yearInReviewControllerGetYearInReview",
	});
