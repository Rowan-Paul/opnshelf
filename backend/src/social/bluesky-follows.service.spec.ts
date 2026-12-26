import { Response } from "undici";
import {
	BlueskyFollowsService,
	FOLLOWS_BUDGET_MS,
	FOLLOWS_MAX_CACHED_DIDS,
	FOLLOWS_MAX_PAGES,
	FOLLOWS_RETRY_AFTER_MS,
	FOLLOWS_TTL_MS,
	FOLLOWS_WALK_COST,
} from "./bluesky-follows.service";

const { safeFetch } = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("../common/safe-fetch", () => ({ safeFetch }));

const VIEWER = "did:plc:viewer";

describe("BlueskyFollowsService", () => {
	let service: BlueskyFollowsService;
	let pageCount: number;
	let pageSize: number;
	let latencyMs: number;

	/** Page `n` holds `<actor>/<n>-0`, `<actor>/<n>-1`, ...; its cursor is the next page. */
	const servePage = async (url: string) => {
		await new Promise((resolve) => setTimeout(resolve, latencyMs));
		const params = new URL(url).searchParams;
		const page = Number(params.get("cursor") ?? 0);
		return new Response(
			JSON.stringify({
				follows: Array.from({ length: pageSize }, (_, i) => ({
					did: `${params.get("actor")}/${page}-${i}`,
				})),
				...(page + 1 < pageCount ? { cursor: String(page + 1) } : {}),
			}),
		);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		safeFetch.mockReset().mockImplementation(servePage);
		service = new BlueskyFollowsService();
		pageCount = 3;
		pageSize = 1;
		latencyMs = 80;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const read = async (actor = VIEWER) => {
		let dids: string[] = [];
		for await (const batch of service.batches(actor)) {
			dids = dids.concat(batch);
		}
		return dids;
	};
	/** Reads while the clock runs for `ms`. */
	const readFor = async (ms: number, actor = VIEWER) => {
		const result = read(actor);
		await vi.advanceTimersByTimeAsync(ms);
		return result;
	};
	const all = (pages: number, actor = VIEWER) =>
		Array.from({ length: pages }, (_, page) => `${actor}/${page}-0`);

	it("answers a repeat visit from memory, until the hour is over", async () => {
		expect(await readFor(240)).toEqual(all(3));
		expect(await readFor(0)).toEqual(all(3));
		expect(safeFetch).toHaveBeenCalledTimes(3);

		await vi.advanceTimersByTimeAsync(FOLLOWS_TTL_MS);
		await readFor(240);
		expect(safeFetch).toHaveBeenCalledTimes(6);
	});

	it("ends at the budget and finishes the walk in the background", async () => {
		pageCount = 50;
		latencyMs = 300;

		const first = await readFor(FOLLOWS_BUDGET_MS);
		expect(first).toEqual(all(6));
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await readFor(0)).toEqual(all(10));

		await vi.advanceTimersByTimeAsync(50 * 300);
		expect(await readFor(0)).toEqual(all(50));
		expect(safeFetch).toHaveBeenCalledTimes(50);
	});

	it("stops asking Bluesky when the reader has enough, and resumes there", async () => {
		const reading = (async () => {
			for await (const batch of service.batches(VIEWER)) return batch;
		})();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await reading).toEqual(all(1));
		expect(safeFetch).toHaveBeenCalledTimes(1);

		expect(await readFor(160)).toEqual(all(3));
		expect(safeFetch).toHaveBeenCalledTimes(3);
	});

	it("shares one walk between simultaneous visits of a viewer", async () => {
		const other = read("did:plc:other");
		const [first, second] = [read(), read()];
		await vi.advanceTimersByTimeAsync(240);

		expect(await first).toEqual(all(3));
		expect(await second).toEqual(all(3));
		expect(await other).toEqual(all(3, "did:plc:other"));
		expect(safeFetch).toHaveBeenCalledTimes(6);
	});

	it.each([
		["a refused page", async () => new Response("", { status: 502 })],
		[
			"a dropped connection",
			async () => {
				throw new Error("socket hang up");
			},
		],
		["an unreadable page", async () => new Response("<html>")],
	])("continues a walk that broke off on %s after a pause", async (_, fail) => {
		safeFetch.mockImplementationOnce(servePage).mockImplementationOnce(fail);
		expect(await readFor(80)).toEqual(all(1));
		expect(await readFor(0)).toEqual(all(1));
		expect(safeFetch).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(FOLLOWS_RETRY_AFTER_MS);
		expect(await readFor(160)).toEqual(all(3));
	});

	it("waits for a silent Bluesky once, not on every visit", async () => {
		safeFetch.mockImplementation(
			(_url: string, { signal }: { signal: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener("abort", () => reject(signal.reason));
				}),
		);
		expect(await readFor(FOLLOWS_BUDGET_MS)).toEqual([]);
		expect(await readFor(0)).toEqual([]);
		expect(safeFetch).toHaveBeenCalledTimes(1);

		// The silent page is given up after 5 s; then the pause applies.
		await vi.advanceTimersByTimeAsync(5_000 - FOLLOWS_BUDGET_MS);
		safeFetch.mockImplementation(servePage);
		expect(await readFor(0)).toEqual([]);
		await vi.advanceTimersByTimeAsync(FOLLOWS_RETRY_AFTER_MS);
		expect(await readFor(240)).toEqual(all(3));
	});

	it("reads at most 100 pages", async () => {
		pageCount = FOLLOWS_MAX_PAGES + 5;
		latencyMs = 1;
		expect(await readFor(1_000)).toHaveLength(FOLLOWS_MAX_PAGES);
		expect(await readFor(0)).toHaveLength(FOLLOWS_MAX_PAGES);
		expect(safeFetch).toHaveBeenCalledTimes(FOLLOWS_MAX_PAGES);
	});

	it("forgets the oldest viewer when the follows no longer fit", async () => {
		pageCount = 1;
		pageSize = FOLLOWS_MAX_CACHED_DIDS / 2 - FOLLOWS_WALK_COST;
		for (const viewer of ["a", "b", "c"]) await readFor(80, viewer);
		expect(safeFetch).toHaveBeenCalledTimes(3);

		await readFor(0, "c");
		await readFor(0, "b");
		expect(safeFetch).toHaveBeenCalledTimes(3);
		await readFor(80, "a");
		expect(safeFetch).toHaveBeenCalledTimes(4);
	});

	it("stops a walk that was forgotten while someone waits for it", async () => {
		pageCount = 10;
		const reading = read();
		await vi.advanceTimersByTimeAsync(80);
		const full = JSON.stringify({
			follows: Array(FOLLOWS_MAX_CACHED_DIDS).fill({ did: "did:plc:x" }),
		});
		safeFetch.mockImplementationOnce(async () => new Response(full));
		await readFor(0, "big");
		await vi.advanceTimersByTimeAsync(FOLLOWS_BUDGET_MS);

		// The page under way still counts; the third is never asked for.
		expect(await reading).toEqual(all(2));
		expect(safeFetch).toHaveBeenCalledTimes(3);
	});

	it("also limits viewers without any follows", async () => {
		pageCount = 1;
		pageSize = 0;
		latencyMs = 0;
		const fits = FOLLOWS_MAX_CACHED_DIDS / FOLLOWS_WALK_COST;
		const walks = (service as unknown as { walks: Map<string, unknown> }).walks;
		for (let i = 0; i < fits; i++)
			walks.set(`${i}`, { dids: [], startedAt: 1e15 });

		await readFor(0);
		expect(walks.size).toBe(fits);
		expect(walks.has("0")).toBe(false);
	});
});
