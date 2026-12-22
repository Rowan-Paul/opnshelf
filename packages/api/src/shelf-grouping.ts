import type { ShelfResponseDto } from "./generated/types.gen";

export const episodeGroupingOptions = [
	{ key: "none", label: "None" },
	{ key: "day", label: "By day" },
	{ key: "show", label: "By show" },
] as const;

export type EpisodeGrouping = (typeof episodeGroupingOptions)[number]["key"];

export function episodeGrouping(value: unknown): EpisodeGrouping {
	return value === "day" || value === "show" ? value : "none";
}

export function groupedEpisodeLabel(count: number) {
	return count === 1 ? "1 episode" : `${count} episodes`;
}

export function shelfItemKey(item: ShelfResponseDto["items"][number], grouping: EpisodeGrouping) {
	if (item.type === "movie" || !item.groupedEpisodes) return item.id;
	return `group:${item.showId}:${grouping === "day" ? (item.dayKey ?? "undated") : "show"}`;
}
