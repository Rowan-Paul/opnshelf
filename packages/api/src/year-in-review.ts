import type { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import { ACHIEVEMENT_COVERS } from "./achievements";
import type {
	YearInReviewDto,
	YearInReviewHoursDto,
	YearInReviewTopTitleDto,
	YearInReviewTitleDto,
	YearOnOpnshelfDto,
} from "./generated/types.gen";
import { formatInstant } from "./time";
import { userSegment } from "./user-link";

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

export const yearInReviewPath = (handleOrDid: string, year: number): string =>
	`/profile/${userSegment(handleOrDid)}/year/${year}`;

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

export type YearInReviewWho = {
	subject: string;
	inline: string;
	title: string;
	owned: string;
};

export const yearInReviewWho = (
	name: string,
	isOwner: boolean,
): YearInReviewWho =>
	isOwner
		? { subject: "You", inline: "you", title: "Your", owned: "yours" }
		: { subject: name, inline: name, title: `${name}'s`, owned: `${name}'s` };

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

export const yearInReviewStreak = ({
	longestStreak,
	longestStreakStart,
}: Pick<
	YearInReviewDto,
	"longestStreak" | "longestStreakStart"
>): YearInReviewFact | undefined =>
	longestStreak > 1 && longestStreakStart
		? {
				headline: `${longestStreak} days in a row`,
				detail: streakDays(longestStreakStart, longestStreak),
			}
		: undefined;

export function yearInReviewFacts(
	review: YearInReviewDto,
	who: YearInReviewWho,
): YearInReviewFact[] {
	const streak = yearInReviewStreak(review);
	const active = `watched something on ${plural(review.activeDays, "day")}`;
	return [
		...(review.busiestDay && review.busiestDay.count > 1
			? [
					{
						headline: formatDay(review.busiestDay.date),
						detail: `Busiest day: ${plural(review.busiestDay.count, "Watch", "Watches")}.`,
					},
				]
			: []),
		{
			headline: streak?.headline ?? "One day at a time",
			detail: streak
				? `Longest streak: ${streak.detail}. ${who.subject} ${active} in total.`
				: `No streaks, but ${who.inline} ${active}.`,
		},
	];
}

export type YearInReviewChart = YearInReviewFact & {
	summary: string;
	bars: { label: string; tick: string; watches: number; share: number }[];
};

const chart = (
	bars: { label: string; tick: string; watches: number }[],
	describe: (peak: string, share: string) => YearInReviewFact,
): YearInReviewChart | undefined => {
	const most = Math.max(...bars.map(({ watches }) => watches));
	const peak = bars.find(({ watches }) => watches === most);
	if (!peak || most === 0) return undefined;
	const total = bars.reduce((sum, { watches }) => sum + watches, 0);
	return {
		...describe(peak.label, `${most} of ${plural(total, "Watch", "Watches")}`),
		summary: bars
			.filter(({ watches }) => watches)
			.map(({ label, watches }) => `${label}: ${watches}`)
			.join(", "),
		bars: bars.map((bar) => ({ ...bar, share: bar.watches / most })),
	};
};

export const yearInReviewMonthChart = ({
	months,
}: Pick<YearInReviewDto, "months">): YearInReviewChart | undefined =>
	chart(
		Array.from({ length: 12 }, (_, index) => {
			const label = yearInReviewMonth(index + 1);
			return {
				label,
				tick: label.slice(0, 3),
				watches: months.find(({ month }) => month === index + 1)?.watches ?? 0,
			};
		}),
		(peak, share) => ({
			headline: peak,
			detail: `Busiest month: ${share}.`,
		}),
	);

export const yearInReviewWeekdayChart = ({
	weekdayWatches,
}: Pick<YearInReviewDto, "weekdayWatches">): YearInReviewChart | undefined =>
	chart(
		YEAR_IN_REVIEW_WEEKDAYS.map((label, index) => ({
			label,
			tick: label.slice(0, 3),
			watches: weekdayWatches[index] ?? 0,
		})),
		(peak, share) => ({
			headline: `${peak}s`,
			detail: `Most popular day: ${share}.`,
		}),
	);

export function yearInReviewHourChart(
	{ hourWatches, untimedWatches }: YearInReviewHoursDto,
	timeFormat?: string,
): YearInReviewChart | undefined {
	const clock = (hour: number) =>
		timeFormat === "12h"
			? `${hour % 12 || 12} ${hour % 24 < 12 ? "am" : "pm"}`
			: `${String(hour % 24).padStart(2, "0")}:00`;
	return chart(
		hourWatches.map((watches, hour) => ({
			label: `${clock(hour)} to ${clock(hour + 1)}`,
			tick: hour % 6 === 0 ? clock(hour) : "",
			watches,
		})),
		(peak, share) => ({
			headline: peak,
			detail: [
				`Most popular time: ${share}.`,
				...(untimedWatches
					? [
							untimedWatches === 1
								? "1 more has no time, so it's not in here."
								: `${untimedWatches} more have no time, so they're not in here.`,
						]
					: []),
				"Only you can see this.",
			].join(" "),
		}),
	);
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
