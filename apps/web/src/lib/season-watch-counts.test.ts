import { expect, it } from "vitest";
import { seasonWatchCounts } from "./season-watch-counts";

it("counts rewatches in the selected Season without rescanning other Seasons", () => {
	let reads = 0;
	const history = [1, 2, 1, 3].map((seasonNumber) => ({
		get seasonNumber() {
			reads++;
			return seasonNumber;
		},
		episodeNumber: 1,
	}));
	const counts = seasonWatchCounts(history, 1);
	expect(counts.total).toBe(2);
	expect([...counts.byEpisode]).toEqual([[1, 2]]);
	expect(seasonWatchCounts(history, 2).total).toBe(1);
	expect(seasonWatchCounts(history, 1)).toBe(counts);
	expect(reads).toBe(history.length);
	expect(seasonWatchCounts(history.slice(1), 1).total).toBe(1);
	expect(seasonWatchCounts(undefined, 1).total).toBe(0);
});
