import { dbDateOf } from "../common/time";
import type { Watch } from "../notifications/watch-recap";
import { buildYearInReview } from "./year-in-review";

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
			busiestDay: { date: "2026-02-02", count: 2 },
			monthlyWatches: [1, 3, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
			firstWatch: { title: "Movie 1", date: "2026-01-31" },
			lastWatch: { title: "Show 8 · S1 E1", date: "2026-05-10" },
		});
		// Anyone may read this: a timezone or time of day would say too much.
		expect(JSON.stringify(review)).not.toMatch(/New_York|T\d\d:/);
		expect(review.topShows.map((s) => [s.mediaId, s.watchCount])).toEqual([
			["9", 3],
			["8", 1],
		]);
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
	});

	it("returns an empty year and survives an invalid timezone", () => {
		expect(buildYearInReview(2025, [], new Map(), "Nope/Nowhere")).toEqual({
			year: 2025,
			movieWatches: 0,
			episodeWatches: 0,
			showCount: 0,
			activeDays: 0,
			longestStreak: 0,
			busiestDay: null,
			monthlyWatches: Array(12).fill(0),
			topShows: [],
			topMovies: [],
			firstWatch: null,
			lastWatch: null,
		});
	});
});
