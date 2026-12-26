import type { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import { ACHIEVEMENT_COVERS } from "./achievements";
import type {
	YearInReviewDto,
	YearInReviewTopTitleDto,
	YearInReviewTitleDto,
	YearOnOpnshelfDto,
} from "./generated/types.gen";
import { formatInstant } from "./time";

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

const plural = (count: number, one: string, many = `${one}s`) =>
	`${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const yearInReviewSummary = (
	review: Pick<YearInReviewDto, "movieWatches" | "episodeWatches">,
): string =>
	[
		...(review.movieWatches || !review.episodeWatches
			? [plural(review.movieWatches, "movie")]
			: []),
		...(review.episodeWatches || !review.movieWatches
			? [plural(review.episodeWatches, "episode")]
			: []),
	].join(" and ");

export type YearInReviewFact = { headline: string; detail: string };

const formatDay = (date: string) =>
	formatInstant(date, "en-GB", {
		day: "numeric",
		month: "long",
		timeZone: "UTC",
	});

export const yearInReviewDate = formatDay;

export const yearInReviewMonth = (month: number): string =>
	formatInstant(`2026-${String(month).padStart(2, "0")}-01`, "en-GB", {
		month: "long",
		timeZone: "UTC",
	});

const formatShortDay = (date: string) =>
	formatInstant(date, "en-GB", {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	});

export const yearInReviewTitleDates = (
	{
		mediaType,
		watchCount,
		firstDate,
		lastDate,
	}: Pick<
		YearInReviewTopTitleDto,
		"mediaType" | "watchCount" | "firstDate" | "lastDate"
	>,
	year: number,
): string => {
	if (mediaType === "show")
		return firstDate === lastDate
			? formatShortDay(firstDate)
			: `${formatShortDay(firstDate)} to ${formatShortDay(lastDate)}`;
	if (firstDate === lastDate) return `${formatDay(firstDate)} ${year}`;
	const joiner = watchCount === 2 ? "and" : "to";
	return `${formatDay(firstDate)} ${joiner} ${formatDay(lastDate)} ${year}`;
};

export const yearInReviewShowMonths = ({
	monthWatches,
}: Pick<YearInReviewTopTitleDto, "monthWatches">): {
	month: string;
	watches: number;
	share: number;
}[] => {
	const most = Math.max(...monthWatches, 1);
	return monthWatches.map((watches, index) => ({
		month: yearInReviewMonth(index + 1),
		watches,
		share: watches / most,
	}));
};

export const YEAR_IN_REVIEW_WEEKDAYS = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
] as const;

const streakDays = (start: string, days: number) => {
	const first = Temporal.PlainDate.from(start);
	const last = first.add({ days: days - 1 });
	const from =
		first.month === last.month ? String(first.day) : formatDay(start);
	return `${from} to ${formatDay(last.toString())}`;
};

export function yearInReviewFacts(review: YearInReviewDto): YearInReviewFact[] {
	const watches = review.movieWatches + review.episodeWatches;
	const most = Math.max(...review.weekdayWatches);
	const weekday = YEAR_IN_REVIEW_WEEKDAYS[review.weekdayWatches.indexOf(most)];
	return [
		...(review.busiestDay && review.busiestDay.count > 1
			? [
					{
						headline: formatDay(review.busiestDay.date),
						detail: `The busiest day, with ${plural(review.busiestDay.count, "Watch", "Watches")}.`,
					},
				]
			: []),
		{
			headline:
				review.longestStreak === 1
					? "One day at a time"
					: `${review.longestStreak} days in a row`,
			detail: `${
				review.longestStreak > 1 && review.longestStreakStart
					? `${streakDays(review.longestStreakStart, review.longestStreak)}. `
					: ""
			}The longest streak, out of ${plural(review.activeDays, "day")} with a Watch.`,
		},
		...(weekday && most > 0
			? [
					{
						headline: `${weekday}s`,
						detail: `The day that saw the most: ${most} of ${plural(watches, "Watch", "Watches")}.`,
					},
				]
			: []),
	];
}

export const yearInReviewDaysBetween = ({
	firstWatch,
	lastWatch,
}: Pick<YearInReviewDto, "firstWatch" | "lastWatch">): number =>
	firstWatch && lastWatch
		? Temporal.PlainDate.from(firstWatch.date).until(lastWatch.date).days
		: 0;

export function yearOnOpnshelfShare(
	review: Pick<YearInReviewDto, "utcYearWatches">,
	everyone: Pick<YearOnOpnshelfDto, "movieWatches" | "episodeWatches">,
): number | undefined {
	const own = review.utcYearWatches;
	const all = everyone.movieWatches + everyone.episodeWatches;
	const share = own > 0 ? Math.round(all / own) : 0;
	return share > 1 ? share : undefined;
}

export type YearInReviewLook = {
	wall: string;
	ink: string;
	muted: string;
	plank: string;
};

const BONE = "#FFF6E0";
const AMBER = "#F3BC00";

const LOOKS: YearInReviewLook[] = [
	{
		wall: AMBER,
		ink: "#3F2E00",
		muted: "#533D00",
		plank: "#C29300",
	},
	{
		wall: "#6A2F86",
		ink: BONE,
		muted: "#EBCFF5",
		plank: "#481C5D",
	},
	{
		wall: "#B9301B",
		ink: BONE,
		muted: "#FFE0D6",
		plank: "#831D0E",
	},
	{
		wall: "#0B5A43",
		ink: BONE,
		muted: "#C3E3D3",
		plank: "#063A2B",
	},
	{
		wall: "#1F3FBF",
		ink: BONE,
		muted: "#D3DBFF",
		plank: "#132A87",
	},
	{
		wall: "#FFB3C7",
		ink: "#4A0D2A",
		muted: "#6B1D40",
		plank: "#E07F9B",
	},
];

export const yearInReviewLook = (year: number): YearInReviewLook =>
	LOOKS[year % LOOKS.length] ?? LOOKS[0];

export function yearInReviewCase(
	title: Pick<YearInReviewTitleDto, "mediaType" | "mediaId">,
): { cover: string; ink: string } {
	let hash = 7;
	for (const char of `${title.mediaType}${title.mediaId}`)
		hash = (hash * 31 + char.charCodeAt(0)) % 65521;
	return ACHIEVEMENT_COVERS[hash % ACHIEVEMENT_COVERS.length];
}

export const yearInReviewCaseWidth = (watchCount: number): number =>
	Math.min(112, 32 + (watchCount - 1) * 4);

export const YEAR_IN_REVIEW_CASE_LINE = 13;

export const yearInReviewCaseLines = (width: number): number =>
	Math.floor((width - 6) / YEAR_IN_REVIEW_CASE_LINE);

export function yearInReviewCovers(
	review: Pick<YearInReviewDto, "topShows" | "topMovies">,
): YearInReviewTitleDto[] {
	const [show, ...shows] = review.topShows;
	const [movie, ...movies] = review.topMovies;
	return [show, movie, ...shows, ...movies].filter((title) => !!title);
}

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
