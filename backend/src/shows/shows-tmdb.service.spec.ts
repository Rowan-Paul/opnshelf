import { mockEnvironment } from "../../test/env";
import { MemoryTmdbCacheStore } from "../tmdb/tmdb-cache.store";
import { TMDB_DETAIL_CACHE_TTL_MS } from "../tmdb/tmdb-http";
import { ShowsTmdbService } from "./shows-tmdb.service";

const offer = {
	provider_id: 8,
	provider_name: "Netflix",
	logo_path: "",
	display_priority: 1,
};

describe("Up Next season availability", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it("falls back only when season data is absent, and reuses cached reads", async () => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ id: 1, results: {} }))
			.mockResolvedValueOnce(
				Response.json({
					id: 1,
					results: { NL: { link: "", flatrate: [offer] } },
				}),
			)
			.mockResolvedValueOnce(
				Response.json({ id: 2, results: { NL: { link: "", buy: [offer] } } }),
			);
		vi.stubGlobal("fetch", fetch);
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "test" }),
		);
		expect(
			(await service.getUpNextAvailability("1", 2)).results.NL.flatrate,
		).toEqual([offer]);
		await service.getUpNextAvailability("1", 2);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch.mock.calls[0][0]).toContain("/tv/1/season/2/watch/providers?");
		expect(fetch.mock.calls[1][0]).toContain("/tv/1/watch/providers?");
		expect(
			(await service.getUpNextAvailability("1", 3)).results.NL.flatrate,
		).toBeUndefined();
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("leaves the show unread when the caller stopped during the season read", async () => {
		const stop = new AbortController();
		const paths: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string) => {
				paths.push(new URL(input).pathname);
				stop.abort();
				return { ok: true, status: 200, json: async () => ({ results: {} }) };
			}),
		);
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "key" }),
			new MemoryTmdbCacheStore(),
		);
		await service.getUpNextAvailability("1", 1, stop.signal);
		expect(paths).toEqual(["/3/tv/1/season/1/watch/providers"]);
		await service.getUpNextAvailability("1", 1);
		expect(paths).toHaveLength(2);
	});

	it("caches missing seasons across service instances until the detail TTL expires", async () => {
		vi.useFakeTimers();
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
			.mockResolvedValueOnce(Response.json({ id: 1, results: {} }))
			.mockResolvedValueOnce(
				Response.json({ results: { NL: { link: "", flatrate: [offer] } } }),
			);
		vi.stubGlobal("fetch", fetch);
		const config = mockEnvironment({ TMDB_API_KEY: "test" });
		const store = new MemoryTmdbCacheStore();
		const first = new ShowsTmdbService(config, store);
		const second = new ShowsTmdbService(config, store);
		await expect(first.getUpNextAvailability("1", 2)).resolves.toEqual({
			id: 1,
			results: {},
		});
		await expect(second.getUpNextAvailability("1", 2)).resolves.toEqual({
			id: 1,
			results: {},
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(TMDB_DETAIL_CACHE_TTL_MS);
		expect(
			(await second.getUpNextAvailability("1", 2)).results.NL.flatrate,
		).toEqual([offer]);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("falls back on a missing season but does not treat upstream errors as missing data", async () => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 404 }))
			.mockResolvedValueOnce(Response.json({ id: 1, results: {} }))
			.mockResolvedValueOnce(new Response(null, { status: 403 }));
		vi.stubGlobal("fetch", fetch);
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "test" }),
		);
		await expect(service.getUpNextAvailability("1", 2)).resolves.toEqual({
			id: 1,
			results: {},
		});
		await expect(service.getUpNextAvailability("1", 3)).rejects.toThrow(
			"Failed to fetch season availability",
		);
		expect(fetch).toHaveBeenCalledTimes(3);
	});
});

describe("Reads for a caller that goes through many shows", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("reads a show and a Season once each, and shares them with their pages", async () => {
		const paths: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string) => {
				const path = new URL(input).pathname.replace("/3/tv/1", "");
				paths.push(path);
				const body =
					path === ""
						? { id: 1, name: "Show", seasons: [{ season_number: 1 }] }
						: path === "/season/1"
							? { episodes: [{ episode_number: 1 }] }
							: { results: [] };
				return { ok: true, status: 200, json: async () => body };
			}),
		);
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "key" }),
			new MemoryTmdbCacheStore(),
		);

		expect((await service.getShowSummary("1")).name).toBe("Show");
		expect(await service.getSeasonEpisodes("1", 1)).toEqual([
			{ episode_number: 1 },
		]);
		expect(paths).toEqual(["", "/season/1"]);

		await service.getShowDetails("1");
		await service.getSeasonDetails("1", 1);
		expect(paths.slice(2)).toEqual(["/videos", "/season/1/videos"]);
	});

	it("reports a missing show and Season as not found", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })),
		);
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "key" }),
			new MemoryTmdbCacheStore(),
		);
		await expect(service.getShowSummary("1")).rejects.toThrow("Show not found");
		await expect(service.getSeasonEpisodes("1", 1)).rejects.toThrow(
			"Season not found",
		);
	});
});

describe("Episode navigation", () => {
	it.each([
		{ episodeNumber: 4, previous: 2, next: 7 },
		{ episodeNumber: 5, previous: 4, next: 7 },
		{ episodeNumber: 1, previous: null, next: 2 },
		{ episodeNumber: 9, previous: 7, next: null },
	])(
		"finds neighbors of episode $episodeNumber in an unordered season",
		async ({ episodeNumber, previous, next }) => {
			const service = new ShowsTmdbService(
				mockEnvironment({ TMDB_API_KEY: "test" }),
			);
			vi.spyOn(service, "getShowDetails").mockResolvedValue({
				id: 1,
				name: "Show",
				number_of_seasons: 1,
				popularity: 0,
				vote_average: 0,
				vote_count: 0,
			});
			const episodes = [7, 2, 4].map((number) => ({
				id: number,
				name: `Episode ${number}`,
				season_number: 1,
				episode_number: number,
			}));
			vi.spyOn(service, "getSeasonDetails").mockResolvedValue({
				id: 1,
				name: "Season 1",
				season_number: 1,
				episodes,
			});

			await expect(
				service.getEpisodeContext("1", 1, episodeNumber),
			).resolves.toEqual({
				previous:
					previous === null
						? null
						: { seasonNumber: 1, episodeNumber: previous },
				next: next === null ? null : { seasonNumber: 1, episodeNumber: next },
			});
			expect(episodes.map((episode) => episode.episode_number)).toEqual([
				7, 2, 4,
			]);
		},
	);
});

describe("Season poster language", () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each([
		{
			posters: [{ file_path: "/english.jpg", iso_639_1: "en" }],
			expected: "/english.jpg",
		},
		{
			posters: [{ file_path: "/neutral.jpg", iso_639_1: null }],
			expected: "/neutral.jpg",
		},
		{
			posters: [{ file_path: "/hebrew.jpg", iso_639_1: "he" }],
			expected: "/show.jpg",
		},
		{ posters: [], expected: "/show.jpg" },
		{
			posters: [
				{ file_path: "/neutral.jpg", iso_639_1: null },
				{ file_path: "/english.jpg", iso_639_1: "en" },
			],
			expected: "/english.jpg",
		},
	])(
		"uses suitable season artwork or lets clients fall back to the show: $expected",
		async ({ posters, expected }) => {
			const fetch = vi.fn(async (input: string) => {
				const path = new URL(input).pathname;
				if (path.endsWith("/images")) return Response.json({ posters });
				if (path.endsWith("/videos")) return Response.json({ results: [] });
				const season = {
					id: 1,
					name: "Season 1",
					season_number: 1,
					poster_path: "/hebrew.jpg",
				};
				return Response.json(
					path.endsWith("/season/1")
						? { ...season, episodes: [] }
						: { id: 334888, seasons: [season], poster_path: "/show.jpg" },
				);
			});
			vi.stubGlobal("fetch", fetch);
			const service = new ShowsTmdbService(
				mockEnvironment({ TMDB_API_KEY: "test" }),
			);
			const show = await service.getShowDetails("334888");
			const season = await service.getSeasonDetails("334888", 1);
			expect(show.seasons?.[0].poster_path).toBe(expected);
			expect(season.poster_path).toBe(expected);
			expect(
				fetch.mock.calls.filter(([url]) => url.includes("/images")),
			).toHaveLength(1);
		},
	);
});

describe("Season posters in one request", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	const images = (n: number) => ({
		posters: [{ file_path: `/en-${n}.jpg`, iso_639_1: "en" }],
	});

	/** A TMDB whose show has `count` Seasons; `override` replaces a response. */
	function setup(
		count: number,
		override: (url: URL, appended: string[]) => Response | undefined = () =>
			undefined,
		latencyMs = 0,
	) {
		const requests: string[][] = [];
		vi.stubGlobal("fetch", async (input: string) => {
			const url = new URL(input);
			const appended =
				url.searchParams.get("append_to_response")?.split(",") ?? [];
			requests.push(appended.length ? appended : [url.pathname]);
			if (latencyMs)
				await new Promise((resolve) => setTimeout(resolve, latencyMs));
			const response = override(url, appended);
			if (response) return response;
			if (url.pathname.endsWith("/videos"))
				return Response.json({ results: [] });
			const alone = url.pathname.match(/season\/(\d+)\/images$/);
			if (alone) return Response.json(images(Number(alone[1])));
			return Response.json({
				id: 1,
				poster_path: "/show.jpg",
				seasons: Array.from({ length: count }, (_, i) => ({
					season_number: i,
					poster_path: `/default-${i}.jpg`,
				})),
				...Object.fromEntries(
					appended.map((path) => [path, images(Number(path.split("/")[1]))]),
				),
			});
		});
		const service = new ShowsTmdbService(
			mockEnvironment({ TMDB_API_KEY: "test" }),
		);
		return { service, requests };
	}
	const posters = async (
		show: ReturnType<ShowsTmdbService["getShowDetails"]>,
	) => (await show).seasons?.map((season) => season.poster_path);
	const english = (count: number) =>
		Array.from({ length: count }, (_, i) => `/en-${i}.jpg`);

	it.each([
		{ count: 0, imageRequests: 0 },
		{ count: 1, imageRequests: 1 },
		{ count: 20, imageRequests: 1 },
		{ count: 21, imageRequests: 2 },
		{ count: 60, imageRequests: 3 },
	])(
		"reads $count Seasons in $imageRequests requests of at most 20",
		async ({ count, imageRequests }) => {
			const { service, requests } = setup(count);
			expect(await posters(service.getShowDetails("1"))).toEqual(
				english(count),
			);
			expect(requests).toHaveLength(2 + imageRequests);
			expect(Math.max(...requests.map((r) => r.length))).toBeLessThanOrEqual(
				20,
			);
		},
	);

	it("shares its reads with a second visitor and with the Season page", async () => {
		const { service, requests } = setup(8);
		await Promise.all([
			service.getShowDetails("1"),
			service.getShowDetails("1"),
		]);
		await service.getSeasonDetails("1", 3);
		expect(requests.flat().filter((path) => path.includes("images"))).toEqual(
			Array.from({ length: 8 }, (_, i) => `season/${i}/images`),
		);
	});

	it.each([
		["leaves a block out", undefined],
		["puts an error in a block", { success: false, status_code: 34 }],
	])("reads a Season alone when TMDB %s", async (_name, block) => {
		const { service, requests } = setup(3, (_url, appended) =>
			appended.length
				? Response.json({
						"season/0/images": images(0),
						"season/1/images": block,
						"season/2/images": images(2),
					})
				: undefined,
		);
		expect(await posters(service.getShowDetails("1"))).toEqual(english(3));
		expect(requests).toHaveLength(4);
		expect(requests[3]).toEqual(["/3/tv/1/season/1/images"]);
	});

	it("reads every Season alone when TMDB refuses the appended request", async () => {
		const { service } = setup(3, (_url, appended) =>
			appended.length ? new Response(null, { status: 404 }) : undefined,
		);
		expect(await posters(service.getShowDetails("1"))).toEqual(english(3));
	});

	it("keeps the default posters of a failed batch only, and does not cache them", async () => {
		vi.useFakeTimers();
		let down = true;
		const { service, requests } = setup(40, (_url, appended) =>
			down && appended.includes("season/20/images")
				? new Response(null, { status: 503 })
				: undefined,
		);
		const show = posters(service.getShowDetails("1"));
		await vi.runAllTimersAsync();
		expect(await show).toEqual([
			...english(20),
			...Array.from({ length: 20 }, (_, i) => `/default-${i + 20}.jpg`),
		]);
		expect(requests.flat()).not.toContain("/3/tv/1/season/20/images");

		down = false;
		const next = posters(service.getShowDetails("1"));
		await vi.runAllTimersAsync();
		expect(await next).toEqual(english(40));
	});

	it("serves 20 cold 25-Season pages at once while TMDB takes a second", async () => {
		vi.useFakeTimers();
		const { service, requests } = setup(25, undefined, 1000);
		const shows = Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				posters(service.getShowDetails(String(i + 1))),
			),
		);
		await vi.runAllTimersAsync();
		expect(await shows).toEqual(Array.from({ length: 20 }, () => english(25)));
		expect(requests).toHaveLength(20 * 4);
	});

	it("waits out a 429 on a batch and still picks every poster", async () => {
		vi.useFakeTimers();
		const sentAt: number[] = [];
		const { service } = setup(8, (_url, appended) => {
			if (!appended.length) return undefined;
			sentAt.push(performance.now());
			return sentAt.length === 1
				? new Response(null, { status: 429, headers: { "retry-after": "2" } })
				: undefined;
		});
		const show = posters(service.getShowDetails("1"));
		await vi.runAllTimersAsync();
		expect(await show).toEqual(english(8));
		expect(sentAt).toHaveLength(2);
		expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(2000);
	});

	it("leaves out a Season that a Season page is already reading", async () => {
		vi.useFakeTimers();
		const { service, requests } = setup(3, undefined, 100);
		const season = service.getSeasonDetails("1", 1);
		await vi.advanceTimersByTimeAsync(50);
		const show = posters(service.getShowDetails("1"));
		await vi.runAllTimersAsync();
		await season;
		expect(await show).toEqual(english(3));
		expect(requests.flat().filter((path) => path.includes("images"))).toEqual([
			"/3/tv/1/season/1/images",
			"season/0/images",
			"season/2/images",
		]);
	});

	it("fails a fresh read instead of handing the catalogue default posters", async () => {
		const { service } = setup(3, (_url, appended) =>
			appended.length ? new Response(null, { status: 403 }) : undefined,
		);
		await expect(service.getShowDetails("1", { fresh: true })).rejects.toThrow(
			"Failed to fetch season images",
		);
	});
});
