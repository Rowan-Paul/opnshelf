import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryTmdbCacheStore } from "./tmdb-cache.store";
import { TMDB_CACHE_MAX_ENTRIES, TmdbHttpClient } from "./tmdb-http";
import { TMDB_REQUEST_BURST, TMDB_REQUESTS_PER_SECOND } from "./tmdb-pacer";

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: () => null },
		json: () => Promise.resolve(body),
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("TmdbHttpClient.fetchCached", () => {
	it("skips the cached copy on a fresh read but still refreshes it", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ episodes: 8 }))
			.mockResolvedValueOnce(jsonResponse({ episodes: 10 }));
		vi.stubGlobal("fetch", fetchMock);
		const client = new TmdbHttpClient("key");
		await client.fetchCached("https://tmdb/tv/1/season/1", "tv:season:1:1");

		const fresh = await client.fetchCached(
			"https://tmdb/tv/1/season/1",
			"tv:season:1:1",
			undefined,
			{ fresh: true },
		);
		const cached = await client.fetchCached(
			"https://tmdb/tv/1/season/1",
			"tv:season:1:1",
		);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await fresh.json()).toEqual({ episodes: 10 });
		expect(await cached.json()).toEqual({ episodes: 10 });
	});

	it("shares one TMDB request between concurrent misses on the same key", async () => {
		const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 1399 }));
		vi.stubGlobal("fetch", fetchMock);
		const client = new TmdbHttpClient("key");

		const [a, b] = await Promise.all([
			client.fetchCached("https://tmdb/tv/1399", "tv:detail:1399"),
			client.fetchCached("https://tmdb/tv/1399", "tv:detail:1399"),
		]);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(await a.json()).toEqual({ id: 1399 });
		expect(await b.json()).toEqual({ id: 1399 });
	});

	it("shares a failed request instead of repeating it for each waiter", async () => {
		const fetchMock = vi
			.fn()
			.mockImplementation(() =>
				Promise.resolve(jsonResponse({ status_message: "nope" }, 404)),
			);
		vi.stubGlobal("fetch", fetchMock);
		const client = new TmdbHttpClient("key");

		const [a, b] = await Promise.all([
			client.fetchCached("https://tmdb/tv/0", "tv:detail:0"),
			client.fetchCached("https://tmdb/tv/0", "tv:detail:0"),
		]);

		expect(a.status).toBe(404);
		expect(b.status).toBe(404);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("evicts the least recently used key, keeping ones that are still read", async () => {
		const fetchMock = vi
			.fn()
			.mockImplementation((url: string) =>
				Promise.resolve(jsonResponse({ url })),
			);
		vi.stubGlobal("fetch", fetchMock);
		const store = new MemoryTmdbCacheStore();
		const client = new TmdbHttpClient("key", undefined, store);

		await client.fetchCached("https://tmdb/hot", "hot");
		// Filled directly: thousands of requests would sit in the pacer.
		for (let i = 1; i < TMDB_CACHE_MAX_ENTRIES; i++) {
			await store.set(`key:${i}`, { i }, 60_000);
		}
		// Reading "hot" makes key:1 the least recently used entry.
		await client.fetchCached("https://tmdb/hot", "hot");
		await client.fetchCached("https://tmdb/overflow", "overflow");
		fetchMock.mockClear();

		await client.fetchCached("https://tmdb/hot", "hot");
		expect(fetchMock).not.toHaveBeenCalled();
		await client.fetchCached("https://tmdb/1", "key:1");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("TmdbHttpClient pacing", () => {
	function stubFetch(respond: () => unknown) {
		vi.useFakeTimers();
		const sentAt: number[] = [];
		vi.stubGlobal("fetch", () => {
			sentAt.push(Date.now());
			return Promise.resolve(respond());
		});
		return sentAt;
	}

	it("keeps a crawl burst under TMDB's limit across services", async () => {
		const sentAt = stubFetch(() => jsonResponse({}));
		const store = new MemoryTmdbCacheStore();
		const movies = new TmdbHttpClient("key", "movies", store);
		const people = new TmdbHttpClient("key", "people", store);

		const all = Promise.all(
			Array.from({ length: 100 }, (_, i) =>
				(i % 2 ? movies : people).fetchCached(`https://tmdb/${i}`, `${i}`),
			),
		);
		await vi.runAllTimersAsync();

		expect((await all).every((response) => response.ok)).toBe(true);
		expect(sentAt).toHaveLength(100);
		const busiest = Math.max(
			...sentAt.map(
				(start) => sentAt.filter((t) => t >= start && t < start + 1000).length,
			),
		);
		expect(busiest).toBeLessThanOrEqual(
			TMDB_REQUESTS_PER_SECOND + TMDB_REQUEST_BURST,
		);
	});

	it("fails as rate limited instead of queueing without end", async () => {
		const sentAt = stubFetch(() => jsonResponse({}));
		const client = new TmdbHttpClient("key");

		const all = Promise.all(
			Array.from({ length: 500 }, (_, i) => client.fetch(`https://tmdb/${i}`)),
		);
		await vi.runAllTimersAsync();

		const refused = (await all).filter((response) => response.status === 429);
		expect(refused.length).toBeGreaterThan(0);
		expect(refused.length + sentAt.length).toBe(500);
	});

	it("backs off on 429 even when Retry-After is 0, holding other requests too", async () => {
		let calls = 0;
		const sentAt = stubFetch(() =>
			++calls === 1
				? { ...jsonResponse({}, 429), headers: { get: () => "0" } }
				: jsonResponse({}),
		);
		const client = new TmdbHttpClient("key");
		const start = Date.now();

		const limited = client.fetch("https://tmdb/1");
		await vi.advanceTimersByTimeAsync(1);
		const other = client.fetch("https://tmdb/2");
		await vi.runAllTimersAsync();

		expect((await limited).ok).toBe(true);
		expect((await other).ok).toBe(true);
		expect(sentAt).toHaveLength(3);
		expect(sentAt[1] - start).toBeGreaterThanOrEqual(200);
		expect(sentAt[2] - start).toBeGreaterThanOrEqual(200);
	});
});
