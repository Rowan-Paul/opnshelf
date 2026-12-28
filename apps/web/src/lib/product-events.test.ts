import { beforeEach, expect, it, vi } from "vitest";
import {
	captureListChange,
	capturePickForMe,
	captureWatchLogged,
} from "./product-events";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("#/integrations/posthog/provider", () => ({ posthog: { capture } }));
beforeEach(() => vi.clearAllMocks());

it.each([
	["watchlist", "watchlist_changed", {}],
	["favorites", "favorite_changed", {}],
	["a-private-name", "list_item_changed", { list_kind: "custom" }],
])("reports a change to %s without its slug", (slug, event, extra) => {
	captureListChange(slug, "removed", "movie");
	expect(capture.mock.calls).toEqual([
		[event, { action: "removed", media_type: "movie", ...extra }],
	]);
});

it("reports the undated Watches Onboarding saves, and nothing when none were saved", () => {
	captureWatchLogged("show", "show", null, 0);
	expect(capture).not.toHaveBeenCalled();
	captureWatchLogged("show", "show", null, 3);
	expect(capture).toHaveBeenCalledWith("watch_logged", {
		media_type: "show",
		watch_scope: "show",
		source: "web",
		date_kind: "undated",
		items_logged: 3,
	});
});

it("reports a Pick for me request without the genre or service names", () => {
	capturePickForMe(90, {
		type: "movie",
		progress: "both",
		genre: "Horror",
		services: "8,337",
	});
	expect(capture).toHaveBeenCalledWith("pick_for_me_requested", {
		minutes: 90,
		media_type: "movie",
		progress: "both",
		has_genre: true,
		service_count: 2,
	});
});
