import type { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import type {
	YearInReviewDto,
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

export const YEAR_IN_REVIEW_WEEKDAYS = [
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
] as const;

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
			detail: `The longest streak, out of ${plural(review.activeDays, "day")} with a Watch.`,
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

export function yearOnOpnshelfShare(
	review: Pick<YearInReviewDto, "movieWatches" | "episodeWatches">,
	everyone: Pick<YearOnOpnshelfDto, "movieWatches" | "episodeWatches">,
): number | undefined {
	const own = review.movieWatches + review.episodeWatches;
	const all = everyone.movieWatches + everyone.episodeWatches;
	const share = own > 0 ? Math.round(all / own) : 0;
	return share > 1 ? share : undefined;
}

export type YearInReviewSpine = { fill: string; ink: string };
export type YearInReviewLook = {
	wall: string;
	ink: string;
	muted: string;
	plank: string;
	spines: YearInReviewSpine[];
};

const BONE = "#FFF6E0";
const AMBER = "#F3BC00";

const LOOKS: YearInReviewLook[] = [
	{
		wall: AMBER,
		ink: "#3F2E00",
		muted: "#533D00",
		plank: "#C29300",
		spines: [
			{ fill: "#1F3FBF", ink: BONE },
			{ fill: "#B9301B", ink: BONE },
			{ fill: BONE, ink: "#3F2E00" },
			{ fill: "#0B5A43", ink: BONE },
			{ fill: "#6A2F86", ink: BONE },
			{ fill: "#3F2E00", ink: BONE },
		],
	},
	{
		wall: "#6A2F86",
		ink: BONE,
		muted: "#EBCFF5",
		plank: "#481C5D",
		spines: [
			{ fill: AMBER, ink: "#2E0F3D" },
			{ fill: "#FF8A6B", ink: "#2E0F3D" },
			{ fill: BONE, ink: "#6A2F86" },
			{ fill: "#9CCBEF", ink: "#2E0F3D" },
			{ fill: "#B7E08A", ink: "#2E0F3D" },
			{ fill: "#2E0F3D", ink: BONE },
		],
	},
	{
		wall: "#B9301B",
		ink: BONE,
		muted: "#FFE0D6",
		plank: "#831D0E",
		spines: [
			{ fill: AMBER, ink: "#4A0D04" },
			{ fill: "#FFB3C7", ink: "#4A0D04" },
			{ fill: BONE, ink: "#B9301B" },
			{ fill: "#9CCBEF", ink: "#4A0D04" },
			{ fill: "#7FD6B2", ink: "#4A0D04" },
			{ fill: "#4A0D04", ink: BONE },
		],
	},
	{
		wall: "#0B5A43",
		ink: BONE,
		muted: "#C3E3D3",
		plank: "#063A2B",
		spines: [
			{ fill: AMBER, ink: "#062A1F" },
			{ fill: "#FF9270", ink: "#062A1F" },
			{ fill: BONE, ink: "#0B5A43" },
			{ fill: "#E3B1EA", ink: "#062A1F" },
			{ fill: "#9FDCC0", ink: "#062A1F" },
			{ fill: "#052219", ink: BONE },
		],
	},
	{
		wall: "#1F3FBF",
		ink: BONE,
		muted: "#D3DBFF",
		plank: "#132A87",
		spines: [
			{ fill: AMBER, ink: "#0A1550" },
			{ fill: "#FF7A5C", ink: "#0A1550" },
			{ fill: BONE, ink: "#1F3FBF" },
			{ fill: "#FFB3C7", ink: "#0A1550" },
			{ fill: "#7FD6B2", ink: "#0A1550" },
			{ fill: "#0A1550", ink: BONE },
		],
	},
	{
		wall: "#FFB3C7",
		ink: "#4A0D2A",
		muted: "#6B1D40",
		plank: "#E07F9B",
		spines: [
			{ fill: "#B9301B", ink: BONE },
			{ fill: "#1F3FBF", ink: BONE },
			{ fill: BONE, ink: "#4A0D2A" },
			{ fill: AMBER, ink: "#4A0D2A" },
			{ fill: "#0B5A43", ink: BONE },
			{ fill: "#4A0D2A", ink: BONE },
		],
	},
];

export const yearInReviewLook = (year: number): YearInReviewLook =>
	LOOKS[year % LOOKS.length] ?? LOOKS[0];

export function yearInReviewSpine(
	look: YearInReviewLook,
	title: Pick<YearInReviewTitleDto, "mediaType" | "mediaId">,
): YearInReviewSpine {
	let hash = 7;
	for (const char of `${title.mediaType}${title.mediaId}`)
		hash = (hash * 31 + char.charCodeAt(0)) % 65521;
	return look.spines[hash % look.spines.length] ?? look.spines[0];
}

export const yearInReviewSpineWidth = (watchCount: number): number =>
	Math.min(112, 30 + (watchCount - 1) * 4);

export function yearInReviewSpineFontSize(
	title: string,
	width: number,
	length: number,
): number {
	const longestWord = Math.max(...title.split(" ").map((word) => word.length));
	for (let size = 38; size > 13; size--) {
		const lines = Math.floor((width - 8) / (size * 1.05));
		const wrapLoss = lines > 1 ? 0.8 : 1;
		if (
			lines > 0 &&
			longestWord * size * 0.6 <= length &&
			title.length * size * 0.56 <= length * lines * wrapLoss
		)
			return size;
	}
	return 13;
}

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
