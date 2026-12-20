// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PUBLIC_MEDIA_CACHE_CONTROL } from "./cache-control";
import { applyCatalogEdgeCache } from "./catalog-edge-cache";

const ORIGIN = "https://opnshelf.xyz";
const PATH = "/movies/42/example";
const EDGE = "Cloudflare-CDN-Cache-Control";

function html(headers?: HeadersInit, status = 200) {
	return new Response("<html>catalog</html>", {
		status,
		headers: {
			"Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
			"Content-Type": "text/html; charset=UTF-8",
			...headers,
		},
	});
}

describe("catalog edge cache", () => {
	it("short-caches opted-in HTML at Cloudflare only and preserves its body", async () => {
		const result = applyCatalogEdgeCache(
			new Request(ORIGIN + PATH, { headers: { Accept: "text/html" } }),
			html({ Vary: "Accept-Encoding" }),
		);
		expect(result.headers.get("Cache-Control")).toBe("private, no-store");
		expect(result.headers.get(EDGE)).toBe("public, max-age=120");
		expect(await result.text()).toBe("<html>catalog</html>");
	});

	it.each([
		{ Cookie: "opnshelf_session=example" },
		{ Cookie: "opnshelf_session_hint=1" },
		{ Cookie: "preferences=example" },
		{ Authorization: "Bearer example" },
		{ Range: "bytes=0-10" },
	])("rejects request-specific headers: %j", (headers) => {
		const request = new Request(ORIGIN + PATH, {
			headers: { Accept: "text/html", ...headers } as Record<string, string>,
		});
		expect(applyCatalogEdgeCache(request, html()).headers.get(EDGE)).toBe(
			"no-store",
		);
	});

	it.each([
		html({ "Set-Cookie": "example=1" }),
		html({ Vary: "Accept-Language" }),
		html({ "Content-Type": "application/json" }),
		html({ "Cache-Control": "private, no-store" }),
		html({}, 404),
		html({}, 503),
	])("rejects unsafe origin responses", (response) => {
		const request = new Request(ORIGIN + PATH, {
			headers: { Accept: "text/html" },
		});
		expect(applyCatalogEdgeCache(request, response).headers.get(EDGE)).toBe(
			"no-store",
		);
	});

	it("rejects queries, non-GET traffic and requests not accepting HTML", () => {
		for (const request of [
			new Request(`${ORIGIN + PATH}?ref=example`, {
				headers: { Accept: "text/html" },
			}),
			new Request(ORIGIN + PATH, {
				method: "HEAD",
				headers: { Accept: "text/html" },
			}),
			new Request(ORIGIN + PATH, { headers: { Accept: "application/json" } }),
		]) {
			expect(applyCatalogEdgeCache(request, html()).headers.get(EDGE)).toBe(
				"no-store",
			);
		}
	});

	it("leaves non-catalog routes unchanged", () => {
		const response = html();
		expect(
			applyCatalogEdgeCache(new Request(`${ORIGIN}/profile/me`), response),
		).toBe(response);
	});
});
