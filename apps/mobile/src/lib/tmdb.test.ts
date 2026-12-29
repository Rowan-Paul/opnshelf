import { expect, it } from "vitest";
import { posterUrl, tmdbImageSource } from "./tmdb";

it("asks TMDB, and no other host, for WebP", () => {
	expect(tmdbImageSource(posterUrl("/a.jpg"))).toEqual({
		uri: "https://image.tmdb.org/t/p/w342/a.jpg",
		headers: { Accept: expect.stringContaining("image/webp") },
	});
	expect(tmdbImageSource("https://example.test/a.jpg")).toEqual({
		uri: "https://example.test/a.jpg",
	});
	expect(tmdbImageSource(undefined)).toEqual({ uri: undefined });
});
