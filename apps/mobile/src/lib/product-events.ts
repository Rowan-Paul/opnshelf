import type { PickerFilters } from "@opnshelf/api";
import { posthog } from "./posthog";

export function captureWatchLogged(
	mediaType: "movie" | "show",
	watchScope: "movie" | "episode" | "season" | "show",
	watchedAt?: string | null,
	itemsLogged?: number,
) {
	if (itemsLogged === 0) return;
	posthog?.capture("watch_logged", {
		media_type: mediaType,
		watch_scope: watchScope,
		source: "mobile",
		date_kind:
			watchedAt === null ? "undated" : watchedAt ? "specified" : "current",
		...(itemsLogged === undefined ? {} : { items_logged: itemsLogged }),
	});
}

export function capturePickForMe(minutes: number, filters: PickerFilters) {
	posthog?.capture("pick_for_me_requested", {
		minutes,
		media_type: filters.type,
		progress: filters.progress,
		has_genre: Boolean(filters.genre),
		service_count: filters.services?.split(",").length ?? 0,
	});
}
