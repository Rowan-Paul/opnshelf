import {
	defaultReviewYear,
	invalidateYearInReviewQueries,
	neighbouringReviewYears,
	recapYear,
	type YearInReviewDto,
	yearInReviewCardPath,
	yearInReviewCase,
	yearInReviewCaseLines,
	yearInReviewCaseWidth,
	yearInReviewDaysBetween,
	yearInReviewFacts,
	yearInReviewLook,
	yearInReviewPath,
	yearInReviewSummary,
	yearInReviewTitleDates,
	yearOnOpnshelfShare,
} from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";

const luminance = (hex: string) => {
	const [r, g, b] = [1, 3, 5].map((at) => {
		const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
	const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
	return (high + 0.05) / (low + 0.05);
};

describe("Year in Review helpers", () => {
	it("keeps looking back at last year during January", () => {
		const year = (date: string) =>
			defaultReviewYear(Temporal.PlainDate.from(date));
		expect(year("2026-12-31")).toBe(2026);
		expect(year("2027-01-31")).toBe(2026);
		expect(year("2027-02-01")).toBe(2027);
	});

	it("recognises only a yearly Watch Recap", () => {
		expect(
			recapYear({ periodStart: "2026-01-01", periodEnd: "2026-12-31" }),
		).toBe(2026);
		expect(
			recapYear({ periodStart: "2026-01-01", periodEnd: "2026-01-31" }),
		).toBeUndefined();
	});

	it("skips years without Watches when stepping", () => {
		const years = [2026, 2023, 2021];
		expect(neighbouringReviewYears({ year: 2023, years })).toEqual({
			previous: 2021,
			next: 2026,
		});
		expect(neighbouringReviewYears({ year: 2025, years })).toEqual({
			previous: 2023,
			next: 2026,
		});
		expect(neighbouringReviewYears({ year: 2026, years }).next).toBeUndefined();
	});

	it("builds the shared paths and summary", () => {
		expect(yearInReviewPath("a.test", 2026)).toBe("/profile/a.test/year/2026");
		expect(yearInReviewCardPath("a.test", 2026)).toBe(
			"/api/og?handle=a.test&year=2026&format=portrait",
		);
		expect(yearInReviewSummary({ movieWatches: 1, episodeWatches: 2 })).toBe(
			"1 movie and 2 episodes",
		);
		expect(yearInReviewSummary({ movieWatches: 0, episodeWatches: 9 })).toBe(
			"9 episodes",
		);
	});

	it("tells the year's days as facts, and leaves out what an empty year lacks", () => {
		const review = {
			movieWatches: 1,
			episodeWatches: 3,
			activeDays: 2,
			longestStreak: 1,
			busiestDay: { date: "2026-02-02", count: 3 },
			weekdayWatches: [3, 0, 0, 1, 0, 0, 0],
		} as YearInReviewDto;
		expect(yearInReviewFacts(review)).toEqual([
			{ headline: "2 February", detail: "The busiest day, with 3 Watches." },
			{
				headline: "One day at a time",
				detail: "The longest streak, out of 2 days with a Watch.",
			},
			{
				headline: "Mondays",
				detail: "The day that saw the most: 3 of 4 Watches.",
			},
		]);
	});

	it("says which days the longest streak covered", () => {
		const streak = (longestStreakStart: string, longestStreak: number) =>
			yearInReviewFacts({
				activeDays: 14,
				longestStreak,
				longestStreakStart,
				weekdayWatches: [],
			} as unknown as YearInReviewDto)[0]?.detail;
		expect(streak("2026-10-25", 2)).toBe(
			"25 to 26 October. The longest streak, out of 14 days with a Watch.",
		);
		expect(streak("2026-10-30", 4)).toContain("30 October to 2 November.");
	});

	it("dates a top title: a show by its span, a movie by its days", () => {
		const dates = (
			mediaType: "movie" | "show",
			watchCount: number,
			firstDate: string,
			lastDate: string,
		) =>
			yearInReviewTitleDates(
				{ mediaType, watchCount, firstDate, lastDate },
				2026,
			);
		expect(dates("show", 5, "2026-10-21", "2026-11-24")).toBe(
			"21 Oct to 24 Nov",
		);
		expect(dates("movie", 1, "2026-11-05", "2026-11-05")).toBe(
			"5 November 2026",
		);
		expect(dates("movie", 2, "2026-05-03", "2026-11-05")).toBe(
			"3 May and 5 November 2026",
		);
		expect(dates("movie", 3, "2026-05-03", "2026-11-05")).toBe(
			"3 May to 5 November 2026",
		);
	});

	it("counts the days from the first to the last Watch", () => {
		const on = (date: string) => ({
			title: "",
			path: "",
			posterPath: null,
			date,
		});
		const between = (first: string, last: string) =>
			yearInReviewDaysBetween({ firstWatch: on(first), lastWatch: on(last) });
		expect(between("2026-07-31", "2026-11-27")).toBe(119);
		expect(between("2026-07-31", "2026-07-31")).toBe(0);
		expect(yearInReviewDaysBetween({ firstWatch: null, lastWatch: null })).toBe(
			0,
		);
	});

	it("compares with everyone only when others watched too", () => {
		const own = { utcYearWatches: 10 };
		const share = (episodeWatches: number) =>
			yearOnOpnshelfShare(own, { movieWatches: 0, episodeWatches });
		expect(share(52)).toBe(5);
		expect(share(10)).toBeUndefined();
		// The totals are cached, so they can trail behind the Shelf.
		expect(share(4)).toBeUndefined();
		expect(
			yearOnOpnshelfShare(
				{ utcYearWatches: 0 },
				{ movieWatches: 2, episodeWatches: 8 },
			),
		).toBeUndefined();
	});

	it("gives neighbouring years their own look, readable everywhere", () => {
		for (const year of [2021, 2022, 2023, 2024, 2025, 2026]) {
			const look = yearInReviewLook(year);
			expect(look.wall).not.toBe(yearInReviewLook(year + 1).wall);
			for (const [text, surface] of [
				[look.ink, look.wall],
				[look.muted, look.wall],
			])
				expect(
					contrast(text, surface),
					`${year}: ${text} on ${surface}`,
				).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("keeps a title's colour and readable lettering on every case", () => {
		const titles = Array.from({ length: 60 }, (_, id) => ({
			mediaType: "show" as const,
			mediaId: String(id),
		}));
		const cases = titles.map(yearInReviewCase);
		expect(titles.map(yearInReviewCase)).toEqual(cases);
		expect(new Set(cases.map(({ cover }) => cover)).size).toBe(6);
		for (const { cover, ink } of cases)
			expect(contrast(ink, cover), cover).toBeGreaterThanOrEqual(4.5);
	});

	it("thickens a case with its Watches, up to a limit", () => {
		expect(yearInReviewCaseWidth(1)).toBeLessThan(yearInReviewCaseWidth(9));
		expect(yearInReviewCaseWidth(900)).toBe(yearInReviewCaseWidth(400));
		expect(yearInReviewCaseLines(yearInReviewCaseWidth(1))).toBe(2);
	});

	it("refreshes only Year in Review after a Rating change", async () => {
		const client = new QueryClient();
		const review = [{ _id: "yearInReviewControllerGetYearInReview" }];
		const shelf = [{ _id: "shelfControllerGetUserShelf" }];
		client.setQueryData(review, {});
		client.setQueryData(shelf, {});
		await invalidateYearInReviewQueries(client);
		expect(client.getQueryState(review)?.isInvalidated).toBe(true);
		expect(client.getQueryState(shelf)?.isInvalidated).toBe(false);
	});
});
