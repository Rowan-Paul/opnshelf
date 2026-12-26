import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryTmdbCacheStore } from "./tmdb-cache.store";
import { TMDB_MAX_RETRIES, TmdbHttpClient } from "./tmdb-http";
import {
	runInBackground,
	TMDB_BACKGROUND_MAX_QUEUE_MS,
	TMDB_BACKGROUND_QUEUE_SIZE,
	TMDB_REQUEST_BURST,
	TMDB_REQUESTS_PER_SECOND,
} from "./tmdb-pacer";

const LATENCY_MS = 100;

/** Requests by path, with when each reached TMDB. */
let sent: { path: string; at: number }[];
let respond: (path: string) => { status: number; retryAfter?: string };
let client: TmdbHttpClient;
let start: number;

const sentAt = (path: string) => {
	const request = sent.find((r) => r.path === path);
	return request ? request.at - start : undefined;
};
const count = (prefix: string) =>
	sent.filter((r) => r.path.startsWith(prefix)).length;
const read = (path: string) => client.fetchCached(`https://tmdb/${path}`, path);
const readInBackground = (prefix: string, n: number) =>
	runInBackground(() =>
		Promise.all(Array.from({ length: n }, (_, i) => read(`${prefix}${i}`))),
	);
/** Keeps the visitors' queue from ever running empty. */
const saturate = () => {
	let i = 0;
	const add = () => void read(`crawl${i++}`);
	for (let n = 0; n < 60; n++) add();
	const timer = setInterval(add, 1000 / TMDB_REQUESTS_PER_SECOND);
	return () => clearInterval(timer);
};

beforeEach(() => {
	vi.useFakeTimers();
	sent = [];
	respond = () => ({ status: 200 });
	client = new TmdbHttpClient("key", undefined, new MemoryTmdbCacheStore());
	start = Date.now();
	vi.stubGlobal("fetch", async (url: string) => {
		const path = url.replace("https://tmdb/", "");
		sent.push({ path, at: Date.now() });
		const { status, retryAfter } = respond(path);
		await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
		return {
			ok: status === 200,
			status,
			headers: { get: () => retryAfter ?? null },
			json: () => Promise.resolve({ path }),
		};
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("TMDB background lane", () => {
	it("sends a visitor's page at once while a warm-up is queued", async () => {
		void readInBackground("warm", 100);
		await vi.advanceTimersByTimeAsync(500);
		const before = count("warm");
		expect(before).toBeLessThan(100);

		void Promise.all(Array.from({ length: 5 }, (_, i) => read(`page${i}`)));
		await vi.advanceTimersByTimeAsync(1);

		expect(count("page")).toBe(5);
		await vi.runAllTimersAsync();
		expect(count("warm")).toBe(100);
	});

	it("keeps the total rate of ADR 0057 with both lanes busy", async () => {
		void readInBackground("warm", 100);
		void Promise.all(Array.from({ length: 100 }, (_, i) => read(`page${i}`)));
		await vi.runAllTimersAsync();

		expect(sent).toHaveLength(200);
		const busiest = Math.max(
			...sent.map(
				({ at }) => sent.filter((r) => r.at >= at && r.at < at + 1000).length,
			),
		);
		expect(busiest).toBeLessThanOrEqual(
			TMDB_REQUESTS_PER_SECOND + TMDB_REQUEST_BURST,
		);
	});

	it("runs background work at close to the full rate on a quiet site", async () => {
		void readInBackground("warm", 100);
		await vi.advanceTimersByTimeAsync(0);
		// Not ten: the burst stays free for the next visitor.
		expect(count("warm")).toBe(2);
		await vi.advanceTimersByTimeAsync(3500);
		expect(count("warm")).toBe(100);
	});

	it("treats unmarked work as a visitor's", async () => {
		void readInBackground("warm", 50);
		void read("unmarked");
		await vi.advanceTimersByTimeAsync(1);
		expect(sentAt("unmarked")).toBeLessThanOrEqual(1);
	});

	it("still sends one background request a second when visitors never stop", async () => {
		const stop = saturate();
		void readInBackground("job", 20);
		await vi.advanceTimersByTimeAsync(5500);
		stop();
		expect(count("job")).toBe(5);
	});

	it("fails background work that waited too long, not the visitors", async () => {
		const stop = saturate();
		const job = readInBackground("job", 20);
		await vi.advanceTimersByTimeAsync(TMDB_BACKGROUND_MAX_QUEUE_MS + 500);
		stop();
		const statuses = (await job).map((response) => response.status);
		// One a second got through before the rest ran out of time.
		expect(count("job")).toBe(9);
		expect(statuses.filter((status) => status === 429)).toHaveLength(11);
	});

	it("admits as many visitors with background work running as without", async () => {
		const admitted = async (background: number) => {
			client = new TmdbHttpClient("key", undefined, new MemoryTmdbCacheStore());
			sent = [];
			void readInBackground("job", background);
			const pages: ReturnType<typeof read>[] = [];
			// Fills the queue, then keeps it full past the first guaranteed slots.
			for (let i = 0; i < 159; i++) pages.push(read(`page${i}`));
			for (let i = 159; i < 159 + 4 * TMDB_REQUESTS_PER_SECOND; i++) {
				await vi.advanceTimersByTimeAsync(34);
				pages.push(read(`page${i}`));
			}
			await vi.runAllTimersAsync();
			return (await Promise.all(pages)).filter((page) => page.ok).length;
		};

		expect(await admitted(20)).toBeGreaterThanOrEqual(await admitted(0));
	});

	it("never refuses a visitor because background work filled its queue", async () => {
		const job = readInBackground("job", TMDB_BACKGROUND_QUEUE_SIZE + 60);
		await vi.advanceTimersByTimeAsync(0);
		const page = read("page");
		await vi.runAllTimersAsync();

		expect((await page).ok).toBe(true);
		expect((await job).some((response) => response.status === 429)).toBe(true);
	});
});

describe("a visitor who needs a background read", () => {
	it("moves the queued request to the front instead of sending a second", async () => {
		void readInBackground("warm", 100);
		await vi.advanceTimersByTimeAsync(200);
		expect(sentAt("warm99")).toBeUndefined();

		const page = read("warm99");
		await vi.advanceTimersByTimeAsync(1);

		expect(sentAt("warm99")).toBeLessThanOrEqual(201);
		await vi.runAllTimersAsync();
		expect((await page).ok).toBe(true);
		expect(count("warm")).toBe(100);
	});

	it("moves a whole appended request to the front", async () => {
		void readInBackground("warm", 100);
		const seasons = [1, 2].map((n) => ({
			path: `season/${n}/images`,
			url: `https://tmdb/season${n}`,
			cacheKey: `season${n}`,
		}));
		void runInBackground(() =>
			client.fetchCachedAppended("https://tmdb/tv?", seasons, 60_000, {
				isValid: () => false,
			}),
		);
		await vi.advanceTimersByTimeAsync(200);
		expect(count("tv")).toBe(0);

		const poster = read("season2");
		await vi.advanceTimersByTimeAsync(LATENCY_MS + 2);

		// The blocks were missing, so each Season is then read alone, just as fast.
		expect(count("tv")).toBe(1);
		expect(count("season")).toBe(2);
		await vi.runAllTimersAsync();
		expect((await poster).ok).toBe(true);
	});

	it("retries at a visitor's priority once a visitor waits for it", async () => {
		let failed = false;
		respond = (path) => {
			if (path !== "job0" || failed) return { status: 200 };
			failed = true;
			return { status: 500 };
		};
		void readInBackground("job", 1);
		await vi.advanceTimersByTimeAsync(50);
		const page = read("job0");
		void readInBackground("warm", 100);
		await vi.advanceTimersByTimeAsync(LATENCY_MS + 200 + LATENCY_MS + 10);

		expect(await (await page).json()).toEqual({ path: "job0" });
	});

	it("keeps an answer whose sibling was refused in the background", async () => {
		const seasons = [1, 2].map((n) => ({
			path: `season/${n}/images`,
			url: `https://tmdb/season${n}`,
			cacheKey: `season${n}`,
		}));
		void runInBackground(() =>
			client.fetchCachedAppended("https://tmdb/tv?", seasons, 60_000, {
				isValid: () => false,
			}),
		);
		// Leaves room for one of the two reads that follow the empty answer.
		await vi.advanceTimersByTimeAsync(LATENCY_MS - 1);
		// Two are sent at once.
		void readInBackground("job", TMDB_BACKGROUND_QUEUE_SIZE - 1 + 2);
		await vi.advanceTimersByTimeAsync(2);
		// The cache is skipped, so a needless second read would reach TMDB.
		const page = client.fetchCached("https://tmdb/season1", "season1", 60_000, {
			fresh: true,
		});
		await vi.runAllTimersAsync();

		expect((await page).ok).toBe(true);
		expect(count("season1")).toBe(1);
	});

	it("does not start over a read TMDB refused because its sibling had no slot", async () => {
		respond = (path) => ({ status: path === "season1" ? 429 : 200 });
		const seasons = [1, 2].map((n) => ({
			path: `season/${n}/images`,
			url: `https://tmdb/season${n}`,
			cacheKey: `season${n}`,
		}));
		void runInBackground(() =>
			client.fetchCachedAppended("https://tmdb/tv?", seasons, 60_000, {
				isValid: () => false,
			}),
		);
		// As above: room for Season 1, none for Season 2.
		await vi.advanceTimersByTimeAsync(LATENCY_MS - 1);
		void readInBackground("job", TMDB_BACKGROUND_QUEUE_SIZE - 1 + 2);
		await vi.advanceTimersByTimeAsync(2);
		const page = read("season1");
		await vi.runAllTimersAsync();

		expect((await page).status).toBe(429);
		expect(count("season2")).toBe(0);
		// One round: the first attempt and its retries.
		expect(count("season1")).toBe(1 + TMDB_MAX_RETRIES);
	});

	it("does not hang on it through a long pause", async () => {
		respond = (path) =>
			path === "first" ? { status: 429, retryAfter: "30" } : { status: 200 };
		void read("first");
		await vi.advanceTimersByTimeAsync(LATENCY_MS + 10);
		void readInBackground("job", 1);

		const page = read("job0");
		await vi.advanceTimersByTimeAsync(1);

		expect((await page).status).toBe(429);
	});

	it("is not handed the background lane's refusal", async () => {
		const job = readInBackground("job", TMDB_BACKGROUND_QUEUE_SIZE + 60);
		// Asked for in the same tick in which the lane turns the last read away.
		const page = read(`job${TMDB_BACKGROUND_QUEUE_SIZE + 59}`);
		await vi.runAllTimersAsync();

		expect((await page).ok).toBe(true);
		expect((await job).at(-1)?.status).toBe(429);
	});
});

describe("a 429 from TMDB", () => {
	it("holds both lanes back, then sends one overdue background request before the visitors", async () => {
		let limited = false;
		respond = (path) => {
			if (path !== "first" || limited) return { status: 200 };
			limited = true;
			return { status: 429, retryAfter: "2" };
		};
		void read("first");
		await vi.advanceTimersByTimeAsync(LATENCY_MS - 1);
		void readInBackground("job", 5);
		await vi.advanceTimersByTimeAsync(1);
		void read("page");
		await vi.advanceTimersByTimeAsync(1999);
		expect(sent.map((r) => r.path)).toEqual(["first", "job0", "job1"]);

		await vi.runAllTimersAsync();
		// The pause outlasted the second in which background work is owed a slot.
		// After that one, both visitors go before the rest.
		expect(sent.slice(3).map((r) => r.path)).toEqual([
			"job2",
			"first",
			"page",
			"job3",
			"job4",
		]);
	});

	it("fails waiting visitors as rate limited when the pause outlasts their queue", async () => {
		respond = (path) =>
			path === "crawl0" ? { status: 429, retryAfter: "30" } : { status: 200 };
		const crawl = Promise.all(
			Array.from({ length: 60 }, (_, i) => read(`crawl${i}`)),
		);
		await vi.advanceTimersByTimeAsync(2 * LATENCY_MS + 10);

		expect((await crawl).at(-1)?.status).toBe(429);
	});
});
