import { dbDateOf } from "../common/time";
import type { Watch } from "../notifications/watch-recap";
import { buildYearInReview, buildYearInReviewHours } from "./year-in-review";

const movie = (id: string, at: string): Watch => ({
	mediaId: id,
	mediaType: "movie",
	title: `Movie ${id}`,
	posterPath: null,
	watchedDate: dbDateOf(at),
});
const episode = (id: string, at: string, episodeNumber = 1): Watch => ({
	mediaId: id,
	mediaType: "show",
	title: `Show ${id}`,
	posterPath: null,
	seasonNumber: 1,
	episodeNumber,
	watchedDate: dbDateOf(at),
});

describe("buildYearInReviewHours", () => {
	it("counts hours on the User's clock and leaves out days without a time", () => {
		const { hourWatches, untimedWatches } = buildYearInReviewHours(
			[
				"2026-01-10T20:30:00Z",
				// Summer time: the same local hour, an hour earlier in UTC.
				"2026-07-10T19:59:59Z",
				"2026-01-10T23:00:00Z",
				// Noon exactly is how a date without a time is stored.
				"2026-01-10T11:00:00Z",
				"2026-01-10T11:00:01Z",
			].map(dbDateOf),
			"Europe/Amsterdam",
		);
		expect(untimedWatches).toBe(1);
		expect(hourWatches).toHaveLength(24);
		expect([hourWatches[0], hourWatches[12], hourWatches[21]]).toEqual([
			1, 1, 2,
		]);
	});
});

describe("buildYearInReview", () => {
	it("buckets days, months and streaks in the Watcher's timezone", () => {
		const review = buildYearInReview(
			2026,
			[
				// 31 January in New York, although it is February in UTC.
				movie("1", "2026-02-01T03:00:00Z"),
				episode("9", "2026-02-01T18:00:00Z"),
				episode("9", "2026-02-02T18:00:00Z", 2),
				episode("9", "2026-02-02T19:00:00Z", 3),
				episode("8", "2026-05-10T18:00:00Z"),
			],
			new Map(),
			"America/New_York",
		);
		expect(review).toMatchObject({
			movieWatches: 1,
			episodeWatches: 4,
			showCount: 2,
			activeDays: 4,
			longestStreak: 3,
			longestStreakStart: "2026-01-31",
			busiestDay: { date: "2026-02-02", count: 2 },
			// Saturday 31 January, Sunday 1 February, Monday twice, Sunday 10 May.
			weekdayWatches: [2, 0, 0, 0, 0, 1, 2],
			firstWatch: { title: "Movie 1", date: "2026-01-31" },
			lastWatch: { title: "Show 8 · S1 E1", date: "2026-05-10" },
		});
		expect(
			review.months.map(({ month, watches, titles }) => [
				month,
				watches,
				titles.map((t) => [t.mediaId, t.watchCount]),
			]),
		).toEqual([
			[1, 1, [["1", 1]]],
			[2, 3, [["9", 3]]],
			[5, 1, [["8", 1]]],
		]);
		// Anyone may read this: a timezone or time of day would say too much.
		expect(JSON.stringify(review)).not.toMatch(/New_York|T\d\d:/);
		expect(review.topShows.map((s) => [s.mediaId, s.watchCount])).toEqual([
			["9", 3],
			["8", 1],
		]);
		expect(review.topShows[0]).toMatchObject({
			firstDate: "2026-02-01",
			lastDate: "2026-02-02",
			monthWatches: [0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
		});
	});

	it("ranks movies by Rating, then Watches, and keeps five", () => {
		const review = buildYearInReview(
			2026,
			[
				movie("unrated-twice", "2026-01-01T12:00:00Z"),
				movie("unrated-twice", "2026-01-02T12:00:00Z"),
				...["a", "b", "c", "d", "e"].map((id) =>
					movie(id, "2026-03-01T12:00:00Z"),
				),
			],
			new Map([
				["b", 10],
				["d", 7],
			]),
			"UTC",
		);
		expect(review.topMovies.map((m) => m.mediaId)).toEqual([
			"b",
			"d",
			"unrated-twice",
			"a",
			"c",
		]);
		expect(review.topMovies[0].rating).toBe(10);
		expect(review.topMovies[2]).toMatchObject({
			firstDate: "2026-01-01",
			lastDate: "2026-01-02",
		});
	});

	it("keeps a month's most-watched titles, in the order they were started", () => {
		const watches = Array.from({ length: 30 }, (_, i) =>
			movie(`m${i}`, `2026-03-01T${String(i % 24).padStart(2, "0")}:00:00Z`),
		);
		const review = buildYearInReview(
			2026,
			[
				movie("last", "2026-03-31T10:00:00Z"),
				movie("last", "2026-03-31T20:00:00Z"),
				...watches,
			],
			new Map(),
			"UTC",
		);
		const [march] = review.months;
		expect(march).toMatchObject({ watches: 32, titleCount: 31 });
		expect(march.titles).toHaveLength(24);
		expect(march.titles[0].mediaId).toBe("m0");
		expect(march.titles.at(-1)).toMatchObject({
			mediaId: "last",
			watchCount: 2,
		});
	});

	it("gives the first and last Watch the title's poster", () => {
		const review = buildYearInReview(
			2026,
			[{ ...episode("9", "2026-02-01T18:00:00Z"), posterPath: "/nine.jpg" }],
			new Map(),
			"UTC",
		);
		expect(review.firstWatch?.posterPath).toBe("/nine.jpg");
	});

	it("returns an empty year and survives an invalid timezone", () => {
		expect(buildYearInReview(2025, [], new Map(), "Nope/Nowhere")).toEqual({
			year: 2025,
			movieWatches: 0,
			episodeWatches: 0,
			showCount: 0,
			activeDays: 0,
			longestStreak: 0,
			longestStreakStart: null,
			busiestDay: null,
			months: [],
			weekdayWatches: Array(7).fill(0),
			topShows: [],
			topMovies: [],
			firstWatch: null,
			lastWatch: null,
		});
	});
});
