import { type ShelfEpisode, shelfItemKey } from "@opnshelf/api";
import { expect, it } from "vitest";

const episode = (fields: Partial<ShelfEpisode>) =>
	({ type: "episode", showId: "42", ...fields }) as ShelfEpisode;

it("keeps a group's key when its newest Watch is removed", () => {
	const before = episode({ id: "a", groupedEpisodes: 3, dayKey: "2026-10-12" });
	const after = episode({ id: "b", groupedEpisodes: 2, dayKey: "2026-10-12" });
	expect(shelfItemKey(after, "day")).toBe(shelfItemKey(before, "day"));
	expect(shelfItemKey(after, "show")).toBe(shelfItemKey(before, "show"));
});

it("separates days and leaves single Watches keyed by their own id", () => {
	const monday = episode({ id: "a", groupedEpisodes: 2, dayKey: "2026-10-12" });
	const tuesday = episode({
		id: "b",
		groupedEpisodes: 2,
		dayKey: "2026-10-13",
	});
	expect(shelfItemKey(monday, "day")).not.toBe(shelfItemKey(tuesday, "day"));
	expect(shelfItemKey(episode({ id: "c" }), "day")).toBe("c");
});
