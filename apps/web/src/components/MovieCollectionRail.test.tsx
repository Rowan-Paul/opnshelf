import { movieCollectionRail } from "@opnshelf/api";
import { describe, expect, it } from "vitest";

const collection = {
	id: 10,
	name: "Example Collection",
	movies: [
		{ id: 1, title: "First", release_date: "2020-01-01", poster_path: "/1" },
		{ id: 2, title: "Second", release_date: "2021-01-01" },
		{ id: 3, title: "Third", release_date: "2022-01-01" },
		{ id: 4, title: "Fourth", release_date: "2099-01-01" },
		{ id: 5, title: "Announced" },
	],
};

describe("movieCollectionRail", () => {
	it("places the movie and counts the viewer's Watches", () => {
		const rail = movieCollectionRail(collection, "2", [
			{ movieId: "1", watchCount: 2 },
		]);
		expect(rail).toMatchObject({
			name: "Example",
			position: 2,
			total: 5,
			watchedCount: 1,
		});
		expect(rail?.items.map((item) => item.isWatched)).toEqual([
			true,
			false,
			false,
			false,
			false,
		]);
		expect(rail?.items.filter((item) => item.isCurrent)).toMatchObject([
			{ id: "2", year: 2021 },
		]);
	});
});
