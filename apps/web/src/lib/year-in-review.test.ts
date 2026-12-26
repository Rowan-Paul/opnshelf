import {
	defaultReviewYear,
	invalidateYearInReviewQueries,
	neighbouringReviewYears,
	recapYear,
	yearInReviewCardPath,
	yearInReviewPath,
	yearInReviewSummary,
} from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";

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
