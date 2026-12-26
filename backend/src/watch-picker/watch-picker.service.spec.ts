import { Test } from "@nestjs/testing";
import { PrismaService } from "../prisma/prisma.service";
import { MoviesTmdbService } from "../movies/movies-tmdb.service";
import { ShowsTmdbService } from "../shows/shows-tmdb.service";
import { ShowProgressService } from "../shows/show-progress.service";
import {
	ENOUGH_MATCHES,
	MAX_SCAN_MS,
	QUICK_SCAN_MS,
	WatchPickerService,
	watchingBudget,
} from "./watch-picker.service";

vi.mock("../prisma/prisma.service", () => ({ PrismaService: vi.fn() }));

describe("Pick for me", () => {
	const prisma = {
		user: { findUniqueOrThrow: vi.fn() },
		list: { findFirst: vi.fn() },
		trackedEpisode: { findMany: vi.fn() },
	};
	const movies = { getMovieDetails: vi.fn(), getWatchProviders: vi.fn() };
	const shows = {
		getShowSummary: vi.fn(),
		getSeasonEpisodes: vi.fn(),
		getUpNextAvailability: vi.fn(),
	};
	const progress = { getUserUpNextPositions: vi.fn() };
	let service: WatchPickerService;
	const netflix = {
		provider_id: 8,
		provider_name: "Netflix",
		logo_path: "/netflix.png",
		display_priority: 1,
	};
	const episode = (number: number, runtime = 40) => ({
		season_number: 1,
		episode_number: number,
		name: `Episode ${number}`,
		runtime,
		air_date: "2020-01-01",
	});
	beforeEach(async () => {
		vi.resetAllMocks();
		prisma.user.findUniqueOrThrow.mockResolvedValue({ watchCountry: "NL" });
		prisma.list.findFirst.mockResolvedValue({
			items: [
				{ mediaType: "show", mediaId: "1" },
				{ mediaType: "movie", mediaId: "2" },
			],
		});
		prisma.trackedEpisode.findMany.mockResolvedValue([]);
		progress.getUserUpNextPositions.mockResolvedValue([]);
		movies.getMovieDetails.mockResolvedValue({
			title: "Movie",
			runtime: 120,
			release_date: "2020-01-01",
			genres: [{ name: "Drama" }],
		});
		movies.getWatchProviders.mockResolvedValue({
			results: { NL: { flatrate: [netflix] } },
		});
		shows.getShowSummary.mockResolvedValue({
			name: "Show",
			episode_run_time: [40],
			seasons: [{ season_number: 1 }],
			genres: [{ name: "Drama" }],
		});
		shows.getSeasonEpisodes.mockResolvedValue([
			episode(1),
			episode(2),
			episode(3),
			episode(4),
			episode(5),
		]);
		shows.getUpNextAvailability.mockResolvedValue({
			results: { NL: { flatrate: [netflix] } },
		});
		const module = await Test.createTestingModule({
			providers: [
				WatchPickerService,
				{ provide: PrismaService, useValue: prisma },
				{ provide: MoviesTmdbService, useValue: movies },
				{ provide: ShowsTmdbService, useValue: shows },
				{ provide: ShowProgressService, useValue: progress },
			],
		}).compile();
		service = module.get(WatchPickerService);
	});
	it("reserves proportional breaks, capped at fifteen minutes", () => {
		expect(watchingBudget(60)).toBe(54);
		expect(watchingBudget(180)).toBe(165);
		expect(watchingBudget(300)).toBe(285);
	});
	it("offers a movie or a partial show within a three-hour evening", async () => {
		const result = await service.get("did:plc:test", { minutes: 180 });
		expect(
			result.items.map((i) => [i.mediaType, i.minutes, i.episodes.length]),
		).toEqual([
			["show", 160, 4],
			["movie", 120, 0],
		]);
	});
	it("loads the complete Up Next queue once and deduplicates watchlist shows", async () => {
		prisma.trackedEpisode.findMany.mockResolvedValue([
			{ showId: "1", seasonNumber: 1, episodeNumber: 1 },
		]);
		progress.getUserUpNextPositions.mockResolvedValue([
			{ showId: "1", nextEpisode: { seasonNumber: 1, episodeNumber: 2 } },
			{ showId: "3", nextEpisode: { seasonNumber: 1, episodeNumber: 1 } },
		]);
		const result = await service.get("did:plc:test", { minutes: 180 });
		expect(progress.getUserUpNextPositions).toHaveBeenCalledExactlyOnceWith(
			"did:plc:test",
		);
		expect(result.items.filter((i) => i.id === "show:1")).toHaveLength(1);
		expect(
			result.items.find((i) => i.id === "show:1")?.episodes[0].episodeNumber,
		).toBe(2);
		expect(result.items.some((i) => i.id === "show:3")).toBe(true);
	});
	it("selects episodes chronologically without reordering catalogue arrays", async () => {
		const seasons = Object.freeze([{ season_number: 2 }, { season_number: 1 }]);
		const episodes = Object.freeze([episode(2), episode(1)]);
		shows.getShowSummary.mockResolvedValue({ name: "Show", seasons });
		shows.getSeasonEpisodes.mockImplementation(async (_id, seasonNumber) =>
			seasonNumber === 1 ? episodes : [],
		);

		const result = await service.get("did:plc:test", {
			minutes: 180,
			type: "show",
		});

		expect(result.items[0].episodes.map((item) => item.episodeNumber)).toEqual([
			1, 2,
		]);
		expect(shows.getSeasonEpisodes.mock.calls.map((call) => call[1])).toEqual([
			1, 2,
		]);
		expect(seasons.map((season) => season.season_number)).toEqual([2, 1]);
		expect(episodes.map((item) => item.episode_number)).toEqual([2, 1]);
	});
	it("stops at a season unavailable on selected services", async () => {
		shows.getShowSummary.mockResolvedValue({
			name: "Show",
			seasons: [{ season_number: 1 }, { season_number: 2 }],
		});
		shows.getSeasonEpisodes
			.mockResolvedValueOnce([episode(1)])
			.mockResolvedValueOnce([{ ...episode(1), season_number: 2 }]);
		shows.getUpNextAvailability
			.mockResolvedValueOnce({ results: { NL: { flatrate: [netflix] } } })
			.mockResolvedValueOnce({ results: { NL: { flatrate: [] } } });
		const result = await service.get("did:plc:test", {
			minutes: 180,
			services: "8",
		});
		expect(
			result.items.find((i) => i.mediaType === "show")?.episodes,
		).toHaveLength(1);
	});
	it("permits unknown availability when services are cleared", async () => {
		movies.getWatchProviders.mockResolvedValue({ results: {} });
		expect(
			(
				await service.get("did:plc:test", {
					minutes: 180,
					type: "movie",
					services: "8",
				})
			).items,
		).toHaveLength(0);
		expect(
			(await service.get("did:plc:test", { minutes: 180, type: "movie" }))
				.items,
		).toHaveLength(1);
	});
	it.each([
		{ services: "8", expected: [8] },
		{ services: "9,8", expected: [8, 9] },
		{ services: "10", expected: null },
		{ services: undefined, expected: [8, 9] },
	])("filters movie services for $services", async ({ services, expected }) => {
		const providers = [netflix, { ...netflix, provider_id: 9 }];
		movies.getWatchProviders.mockResolvedValue({
			results: { NL: { flatrate: providers, link: "https://example.com" } },
		});

		const { items } = await service.get("did:plc:test", {
			minutes: 180,
			type: "movie",
			services,
		});

		expect(items).toHaveLength(expected === null ? 0 : 1);
		if (expected !== null) {
			expect(items[0].services.map((provider) => provider.provider_id)).toEqual(
				expected,
			);
			expect(items[0].watchLink).toBe("https://example.com");
		}
		expect(providers.map((provider) => provider.provider_id)).toEqual([8, 9]);
	});
	it("labels fallback runtimes and stops before unaired episodes", async () => {
		shows.getSeasonEpisodes.mockResolvedValue([
			{ ...episode(1), runtime: undefined },
			{ ...episode(2), air_date: "2999-01-01" },
		]);
		const item = (
			await service.get("did:plc:test", { minutes: 180, type: "show" })
		).items[0];
		expect(item.estimated).toBe(true);
		expect(item.minutes).toBe(40);
		expect(item.episodes).toHaveLength(1);
	});
	it("excludes unusable runtimes and filters genre and progress", async () => {
		movies.getMovieDetails.mockResolvedValue({
			title: "Movie",
			release_date: "2020-01-01",
			runtime: 0,
		});
		expect(
			(await service.get("did:plc:test", { minutes: 180, type: "movie" }))
				.items,
		).toHaveLength(0);
		expect(
			(await service.get("did:plc:test", { minutes: 180, genre: "Comedy" }))
				.items,
		).toHaveLength(0);
		expect(
			(
				await service.get("did:plc:test", {
					minutes: 180,
					progress: "continue",
				})
			).items,
		).toHaveLength(0);
	});
	it("does not silently turn catalogue failures into a smaller random pool", async () => {
		shows.getShowSummary.mockRejectedValue(new Error("Catalogue unavailable"));
		await expect(service.get("did:plc:test", { minutes: 180 })).rejects.toThrow(
			"Catalogue unavailable",
		);
	});

	it("starts no new reads after one title fails", async () => {
		let showRead: (show: unknown) => void = () => {};
		let seasonRead: (episodes: unknown) => void = () => {};
		prisma.list.findFirst.mockResolvedValue({
			items: [
				{ mediaType: "show", mediaId: "1" },
				{ mediaType: "show", mediaId: "2" },
				{ mediaType: "movie", mediaId: "3" },
			],
		});
		const show = {
			name: "Show",
			seasons: [{ season_number: 1 }, { season_number: 2 }],
		};
		shows.getShowSummary.mockImplementation((id: string) =>
			id === "1"
				? Promise.resolve(show)
				: new Promise((resolve) => {
						showRead = resolve;
					}),
		);
		shows.getSeasonEpisodes.mockImplementation(
			() =>
				new Promise((resolve) => {
					seasonRead = resolve;
				}),
		);
		let fail: (error: Error) => void = () => {};
		movies.getMovieDetails.mockReturnValue(
			new Promise((_resolve, reject) => {
				fail = reject;
			}),
		);
		const rejected = expect(
			service.get("did:plc:test", { minutes: 180 }),
		).rejects.toThrow("Catalogue unavailable");
		await vi.waitFor(() =>
			expect(shows.getSeasonEpisodes).toHaveBeenCalledOnce(),
		);
		fail(new Error("Catalogue unavailable"));
		await rejected;

		seasonRead([episode(1)]);
		showRead(show);
		await new Promise((resolve) => setTimeout(resolve));
		expect(shows.getSeasonEpisodes).toHaveBeenCalledOnce();
		expect(shows.getUpNextAvailability).toHaveBeenCalledOnce();
	});

	describe("with a long watchlist", () => {
		const TOTAL = 300;
		const watchlist = Array.from({ length: TOTAL }, (_, i) => ({
			mediaType: "movie",
			mediaId: String(i),
		}));
		const movie = {
			title: "Movie",
			runtime: 100,
			release_date: "2020-01-01",
			genres: [{ name: "Drama" }],
		};
		const after = <T>(ms: number, value: T) =>
			new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
		const pick = (genre?: string, signal?: AbortSignal) =>
			service.get("did:plc:test", { minutes: 180, genre }, signal);
		beforeEach(() => {
			vi.useFakeTimers();
			prisma.list.findFirst.mockResolvedValue({ items: watchlist });
			movies.getMovieDetails.mockImplementation(() => after(200, movie));
		});
		afterEach(() => {
			vi.restoreAllMocks();
			vi.useRealTimers();
		});

		it("stops reading titles once it has enough matches", async () => {
			const answer = pick();
			await vi.advanceTimersByTimeAsync(QUICK_SCAN_MS);
			const { items } = await answer;
			expect(items.length).toBeGreaterThanOrEqual(ENOUGH_MATCHES);
			expect(items.length).toBeLessThanOrEqual(ENOUGH_MATCHES * 2);
			const reads = movies.getMovieDetails.mock.calls.length;
			await vi.advanceTimersByTimeAsync(MAX_SCAN_MS);
			expect(movies.getMovieDetails).toHaveBeenCalledTimes(reads);
		});

		it("returns every match in watchlist order while reads are quick", async () => {
			movies.getMovieDetails.mockResolvedValue(movie);
			expect((await pick()).items.map((item) => item.mediaId)).toEqual(
				watchlist.map((item) => item.mediaId),
			);
		});

		it("gives the end of the watchlist the same chance as its start", async () => {
			const seen = new Array<number>(TOTAL).fill(0);
			for (let run = 0; run < 100; run++) {
				const answer = pick();
				await vi.advanceTimersByTimeAsync(QUICK_SCAN_MS);
				for (const { mediaId } of (await answer).items) seen[Number(mediaId)]++;
			}
			const share = (from: number, to: number) =>
				seen.slice(from, to).reduce((sum, count) => sum + count, 0) /
				seen.reduce((sum, count) => sum + count, 0);
			for (const third of [0, 100, 200])
				expect(share(third, third + 100)).toBeCloseTo(1 / 3, 1);
		});

		it("never says nothing fits when it ran out of time first", async () => {
			const rejected = expect(pick("Western")).rejects.toMatchObject({
				status: 503,
			});
			await vi.advanceTimersByTimeAsync(MAX_SCAN_MS);
			await rejected;
			const reads = movies.getMovieDetails.mock.calls.length;
			await vi.advanceTimersByTimeAsync(MAX_SCAN_MS);
			expect(movies.getMovieDetails).toHaveBeenCalledTimes(reads);
		});

		it("keeps to its time limit when cached reads never let a timer fire", async () => {
			let clock = 0;
			vi.setSystemTime(clock);
			movies.getMovieDetails.mockImplementation(async () => {
				clock += 100;
				vi.setSystemTime(clock);
				return movie;
			});
			await expect(pick("Western")).rejects.toMatchObject({ status: 503 });
			expect(movies.getMovieDetails.mock.calls.length).toBeLessThan(TOTAL);
		});

		it("says nothing fits after reading every title", async () => {
			movies.getMovieDetails.mockResolvedValue(movie);
			expect((await pick("Western")).items).toEqual([]);
			expect(movies.getMovieDetails).toHaveBeenCalledTimes(TOTAL);
		});

		it("returns the matches it has when a title hangs", async () => {
			vi.spyOn(Math, "random").mockReturnValue(0.999_999);
			movies.getMovieDetails.mockImplementation((id: string) =>
				id === "7" ? new Promise(() => {}) : Promise.resolve(movie),
			);
			const answer = pick();
			await vi.advanceTimersByTimeAsync(MAX_SCAN_MS);
			expect((await answer).items.map((item) => item.mediaId)).toEqual([
				"0",
				"1",
				"2",
				"3",
				"4",
				"5",
				"6",
				"8",
				"9",
				"10",
				"11",
			]);
		});

		it("stops reading when the client disconnects", async () => {
			const client = new AbortController();
			const answer = pick(undefined, client.signal);
			await vi.advanceTimersByTimeAsync(250);
			client.abort();
			await answer;
			const reads = movies.getMovieDetails.mock.calls.length;
			await vi.advanceTimersByTimeAsync(MAX_SCAN_MS);
			expect(movies.getMovieDetails).toHaveBeenCalledTimes(reads);
			expect(reads).toBeLessThan(20);
		});
	});
});
