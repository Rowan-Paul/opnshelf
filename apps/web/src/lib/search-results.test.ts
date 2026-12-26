import type { UnifiedSearchResultDto } from "@opnshelf/api";
import { describe, expect, it } from "vitest";
import {
	buildSearchLocation,
	collectShownKeys,
	dedupeResults,
	isSearchTabLoading,
	searchLocationNeedsUpdate,
	searchRouteSchema,
	toUnseenDiscoverItems,
} from "./search-results";

function result(
	overrides: Partial<UnifiedSearchResultDto> & {
		id: number;
		media_type: "movie" | "tv";
	},
): UnifiedSearchResultDto {
	return { popularity: 0, vote_average: 0, vote_count: 0, ...overrides };
}

describe("searchRouteSchema", () => {
	it("coerces a page string from the URL", () => {
		expect(
			searchRouteSchema.parse({ q: "dune", type: "movies", page: "3" }),
		).toEqual({ q: "dune", type: "movies", page: 3 });
	});

	it("rejects a page below one or not a number", () => {
		expect(() => searchRouteSchema.parse({ page: "0" })).toThrow();
		expect(() => searchRouteSchema.parse({ page: "-2" })).toThrow();
		expect(() => searchRouteSchema.parse({ page: "abc" })).toThrow();
	});
});

describe("buildSearchLocation", () => {
	it("drops every default and keeps the rest", () => {
		expect(buildSearchLocation({ query: "dune", tab: "all", page: 1 })).toEqual(
			{ q: "dune" },
		);
		expect(buildSearchLocation({ query: "", tab: "cast", page: 1 })).toEqual({
			type: "cast",
		});
		expect(buildSearchLocation({ query: "", tab: "all", page: 2 })).toEqual({
			page: 2,
		});
		expect(
			buildSearchLocation({ query: "dune", tab: "shows", page: 4 }),
		).toEqual({ q: "dune", type: "shows", page: 4 });
	});
});

describe("searchLocationNeedsUpdate", () => {
	it("rewrites an unknown type in the URL back to All", () => {
		expect(
			searchLocationNeedsUpdate(
				{ query: "", tab: "all", page: 1 },
				{ type: "bogus", page: 1 },
			),
		).toBe(true);
	});
});

describe("dedupeResults / mediaKey", () => {
	it("keeps the first of repeated ids but allows the same id across types", () => {
		const movie = result({ id: 1, media_type: "movie", title: "first" });
		const dupe = result({ id: 1, media_type: "movie", title: "second" });
		const show = result({ id: 1, media_type: "tv" });
		expect(dedupeResults([movie, dupe, show])).toEqual([movie, show]);
	});
});

describe("discover rows", () => {
	it("collects keys across rows and hides already-shown titles", () => {
		const shown = collectShownKeys([
			[result({ id: 1, media_type: "movie" })],
			[],
			[
				result({ id: 2, media_type: "tv" }),
				result({ id: 3, media_type: "movie" }),
			],
		]);
		expect(shown).toEqual(new Set(["movie-1", "tv-2", "movie-3"]));

		const movies = toUnseenDiscoverItems(
			[
				{ id: 1, title: "Shown" },
				{ id: 2, title: "Same id, other type" },
				{ id: 4, title: "Fresh" },
			],
			"movie",
			shown,
		);
		expect(movies.map((m) => [m.id, m.media_type, m.title])).toEqual([
			[2, "movie", "Same id, other type"],
			[4, "movie", "Fresh"],
		]);

		const shows = toUnseenDiscoverItems(
			[
				{ id: 2, name: "Shown" },
				{ id: 5, name: "Fresh" },
			],
			"tv",
			shown,
		);
		expect(shows.map((s) => s.id)).toEqual([5]);
	});
});

describe("isSearchTabLoading", () => {
	const idle = {
		isAuthenticated: true,
		isSearching: false,
		isSearchingPeople: false,
		isSearchingCast: false,
	};

	it("waits on the Users search only on its tab and only when signed in", () => {
		expect(
			isSearchTabLoading({ ...idle, tab: "people", isSearchingPeople: true }),
		).toBe(true);
		expect(
			isSearchTabLoading({ ...idle, tab: "all", isSearchingPeople: true }),
		).toBe(false);
		expect(
			isSearchTabLoading({
				...idle,
				tab: "people",
				isSearchingPeople: true,
				isAuthenticated: false,
			}),
		).toBe(false);
	});
});
