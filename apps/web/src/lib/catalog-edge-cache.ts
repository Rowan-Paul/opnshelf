import { PUBLIC_MEDIA_CACHE_CONTROL } from "./cache-control";

const RETRIEVAL_ONLY_HEADERS = [
	"authorization",
	"cookie",
	"proxy-authorization",
	"range",
	"if-match",
	"if-none-match",
	"if-modified-since",
	"if-unmodified-since",
	"if-range",
];

const CATALOG_PREFIX = /^\/(?:movies|shows|people)\//;

/** Only Cloudflare may share an explicitly public catalog HTML response. */
export function applyCatalogEdgeCache(
	request: Request,
	response: Response,
): Response {
	const url = new URL(request.url);
	if (!CATALOG_PREFIX.test(url.pathname)) return response;

	const vary = response.headers.get("vary");
	const canShare =
		request.method === "GET" &&
		url.search === "" &&
		(request.headers.get("accept") ?? "").includes("text/html") &&
		!RETRIEVAL_ONLY_HEADERS.some((header) => request.headers.has(header)) &&
		response.status === 200 &&
		response.headers.get("cache-control") === PUBLIC_MEDIA_CACHE_CONTROL &&
		/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "") &&
		!response.headers.has("set-cookie") &&
		(!vary ||
			vary
				.split(",")
				.every((key) => key.trim().toLowerCase() === "accept-encoding"));

	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	headers.set(
		"Cloudflare-CDN-Cache-Control",
		canShare ? "public, max-age=120" : "no-store",
	);
	return new Response(response.body, {
		headers,
		status: response.status,
		statusText: response.statusText,
	});
}
