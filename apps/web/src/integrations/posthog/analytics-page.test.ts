import { analyticsPage } from "@opnshelf/api";
import { expect, it } from "vitest";

const web = (routeId: string, params = {}) =>
	analyticsPage(routeId.split("/"), params);

it.each([
	[web("/"), analyticsPage(["(tabs)"]), "/"],
	[
		web("/profile/$handle/", { handle: "alice.test" }),
		analyticsPage(["profile", "[handle]"], { handle: "alice.test" }),
		"/profile/*",
	],
	[
		web("/profile/$handle_/year/$year", { handle: "alice.test", year: "2026" }),
		analyticsPage(["profile", "[handle]", "year", "[year]"]),
		"/profile/*/year/*",
	],
	[
		web("/profile/$handle/lists/$listSlug", { listSlug: "private name" }),
		analyticsPage(["profile", "[handle]", "lists", "[slug]"]),
		"/profile/*/lists/*",
	],
	[
		web("/settings/$section", { section: "privacy" }),
		analyticsPage(["settings", "privacy"]),
		"/settings/privacy",
	],
	[
		web("/integrations/$provider_/attention", { provider: "trakt" }),
		analyticsPage(["integrations", "[provider]", "attention"], {
			provider: "trakt",
		}),
		"/integrations/trakt/attention",
	],
	[web("__root__"), analyticsPage(["+not-found"]), "/not-found"],
])("names %s the same on both clients", (webPage, mobilePage, expected) => {
	expect(webPage).toBe(expected);
	expect(mobilePage).toBe(expected);
});

it("never repeats a value someone typed into the address", () => {
	expect(web("/settings/$section", { section: "typed" })).toBe("/settings/*");
	expect(web("/profile/$handle/lists/$listSlug", { listSlug: "privacy" })).toBe(
		"/profile/*/lists/*",
	);
});
