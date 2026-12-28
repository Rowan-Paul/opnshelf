import type { ListSummaryDto } from "@opnshelf/api";
import { describe, expect, it } from "vitest";
import { sortLists } from "./lists-sort";

const list = (
	name: string,
	itemCount: number,
	updatedAt: string,
): ListSummaryDto => ({
	id: name,
	rkey: name,
	name,
	slug: name.toLowerCase().replace(/\s+/g, "-"),
	isDefault: false,
	itemCount,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt,
});

// Mirrors the local data that surfaced the bug: a default-ordered set where
// every sort moves something.
const lists = [
	list("Favorites", 1, "2026-03-01T00:00:00.000Z"),
	list("Watchlist", 3, "2026-05-01T00:00:00.000Z"),
	list("A custom lister", 5, "2026-04-01T00:00:00.000Z"),
];

describe("sortLists", () => {
	it("orders by name, recency and size", () => {
		expect(sortLists(lists, "name").map((l) => l.name)).toEqual([
			"A custom lister",
			"Favorites",
			"Watchlist",
		]);
		expect(sortLists(lists, "updated").map((l) => l.name)).toEqual([
			"Watchlist",
			"A custom lister",
			"Favorites",
		]);
		expect(sortLists(lists, "items").map((l) => l.name)).toEqual([
			"A custom lister",
			"Watchlist",
			"Favorites",
		]);
	});
});
