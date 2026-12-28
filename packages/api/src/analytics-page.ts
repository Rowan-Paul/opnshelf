const CATEGORICAL_VALUES = new Set([
	"profile",
	"privacy",
	"preferences",
	"notifications",
	"connections",
	"integrations",
	"account",
	"help",
	"trakt",
	"popfeed",
	"bingers",
]);

export function analyticsPage(
	routeSegments: readonly string[],
	params: Readonly<Record<string, unknown>> = {},
): string {
	const names = routeSegments.flatMap((segment) => {
		const route = segment.replace(/(?<=[^_])_$/, "");
		if (!route || route === "index" || /^\(.*\)$/.test(route)) return [];
		if (route === "__root__" || route === "+not-found") return ["not-found"];
		const param = /^(?:\$|\[(?:\.\.\.)?)(.+?)\]?$/.exec(route)?.[1];
		if (!param) return [route];
		if (param !== "section" && param !== "provider") return ["*"];
		const value = params[param];
		return [
			typeof value === "string" && CATEGORICAL_VALUES.has(value) ? value : "*",
		];
	});
	return `/${names.join("/")}`;
}

export function analyticsSection(page: string): string {
	return page.split("/")[1] || "home";
}

const MEDIA_PAGES = new Set([
	"/movies/*/*",
	"/shows/*/*",
	"/shows/*/*/seasons/*",
	"/shows/*/*/seasons/*/episodes/*",
]);

export function isMediaPage(page: string): boolean {
	return MEDIA_PAGES.has(page);
}
