import { posthog } from "#/integrations/posthog/provider";

export function captureWatchLogged(
	mediaType: "movie" | "show",
	watchScope: "movie" | "episode" | "season" | "show",
	watchedAt?: string | null,
	itemsLogged?: number,
) {
	if (itemsLogged === 0) return;
	posthog.capture("watch_logged", {
		media_type: mediaType,
		watch_scope: watchScope,
		source: "web",
		date_kind:
			watchedAt === null ? "undated" : watchedAt ? "specified" : "current",
		...(itemsLogged === undefined ? {} : { items_logged: itemsLogged }),
	});
}

export function captureListChange(
	slug: string,
	action: "added" | "removed",
	mediaType: string,
) {
	if (slug === "watchlist") {
		posthog.capture("watchlist_changed", { action, media_type: mediaType });
		return;
	}
	if (slug === "favorites") {
		posthog.capture("favorite_changed", { action, media_type: mediaType });
		return;
	}
	posthog.capture("list_item_changed", {
		action,
		media_type: mediaType,
		list_kind: "custom",
	});
}
