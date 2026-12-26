import { mockEnvironment } from "../../test/env";
import { BackendEnv } from "../config/env.schema";
import { Test, type TestingModule } from "@nestjs/testing";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import { PosterColorsService } from "../movies/poster-colors.service";
import { PrismaService } from "../prisma/prisma.service";
import { isBackground } from "../tmdb/tmdb-pacer";
import { ShowCatalogueService } from "./show-catalogue.service";
import { ShowProgressService } from "./show-progress.service";
import {
	type WatchProvidersResponse,
	ShowsTmdbService,
} from "./shows-tmdb.service";

const mockFetch = vi.fn();

/** One row of the Up Next query, which returns one row per Show. */
const upNextRow = (showId: string, overrides: object = {}) => ({
	showId,
	totalEpisodes: 10,
	episodesWatched: 1,
	watchedDate: new Date("2025-01-01"),
	createdAt: new Date("2025-01-01"),
	lastSeasonNumber: 1,
	lastEpisodeNumber: 1,
	nextSeasonNumber: 2,
	nextEpisodeNumber: 1,
	nextName: "Next",
	nextAirDate: new Date("2025-01-02"),
	nextOverview: null,
	nextStillPath: null,
	title: showId,
	posterPath: null,
	backdropPath: null,
	firstAirYear: null,
	firstAirDate: null,
	overview: null,
	colors: null,
	...overrides,
});
global.fetch = mockFetch;

describe("ShowProgressService", () => {
	let service: ShowProgressService;
	let catalogue: ShowCatalogueService;
	let tmdb: ShowsTmdbService;

	const mockPrismaService = {
		user: { findUniqueOrThrow: vi.fn() },
		trackedEpisode: {
			findMany: vi.fn(),
			findFirst: vi.fn(),
			count: vi.fn(),
			groupBy: vi.fn(),
		},
		show: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			update: vi.fn(),
		},
		season: {
			findMany: vi.fn(),
		},
		episode: {
			findFirst: vi.fn(),
			findMany: vi.fn(),
			count: vi.fn(),
			groupBy: vi.fn(),
		},
		list: {
			findFirst: vi.fn(),
		},
		$queryRaw: vi.fn(),
	};

	const mockBackendEnv = mockEnvironment({
		get: vi.fn((key: string) => {
			if (key === "TMDB_API_KEY") return "test-api-key";
			return undefined;
		}),
	});

	const mockPosterColors = {
		refresh: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		mockFetch.mockReset();
		mockPrismaService.trackedEpisode.findMany.mockResolvedValue([]);
		mockPrismaService.trackedEpisode.groupBy.mockResolvedValue([]);
		mockPrismaService.season.findMany.mockResolvedValue([]);
		mockPrismaService.episode.findMany.mockResolvedValue([]);

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				ShowProgressService,
				ShowCatalogueService,
				ShowsTmdbService,
				{ provide: PrismaService, useValue: mockPrismaService },
				{ provide: BackendEnv, useValue: mockBackendEnv },
				{
					provide: PosterColorsService,
					useValue: mockPosterColors,
				},
			],
		}).compile();

		service = module.get<ShowProgressService>(ShowProgressService);
		catalogue = module.get<ShowCatalogueService>(ShowCatalogueService);
		tmdb = module.get<ShowsTmdbService>(ShowsTmdbService);
		vi.spyOn(tmdb, "getUpNextAvailability").mockResolvedValue({
			id: 1,
			results: {},
		});
	});

	describe("getUserUpNext", () => {
		it("loads all next-episode positions once without pagination or presentation reads", async () => {
			const ids = Array.from({ length: 101 }, (_, index) => String(index + 1));
			mockPrismaService.$queryRaw.mockResolvedValue(
				ids.map((showId) => upNextRow(showId)),
			);
			const colors = vi.spyOn(catalogue, "ensureShowHasColors");
			const positions = await service.getUserUpNextPositions("did:plc:abc123");
			expect(positions).toHaveLength(101);
			expect(positions.at(-1)).toEqual({
				showId: "101",
				nextEpisode: { seasonNumber: 2, episodeNumber: 1 },
			});
			expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
			expect(tmdb.getUpNextAvailability).not.toHaveBeenCalled();
			expect(colors).not.toHaveBeenCalled();
		});
		it("filters flat-rate offers in the watch country before pagination", async () => {
			const ids = ["1", "2", "3", "4"];
			mockPrismaService.$queryRaw.mockResolvedValue(
				ids.map((showId) => upNextRow(showId)),
			);
			mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
				watchCountry: "NL",
				streamingServiceIds: [8],
			});
			vi.spyOn(catalogue, "ensureShowHasColors").mockResolvedValue(null);
			const offer = {
				provider_id: 8,
				provider_name: "Netflix",
				logo_path: "",
				display_priority: 1,
			};
			vi.mocked(tmdb.getUpNextAvailability).mockImplementation(
				async (id): Promise<WatchProvidersResponse> => ({
					id: Number(id),
					results:
						id === "1"
							? { NL: { link: "", buy: [offer] } }
							: id === "3"
								? { US: { link: "", flatrate: [offer] } }
								: { NL: { link: "", flatrate: [offer] } },
				}),
			);
			const filtered = await service.getUserUpNext(
				"did:plc:abc123",
				2,
				1,
				"title",
				"asc",
				undefined,
				"mine",
			);
			expect(filtered).toMatchObject({
				total: 2,
				totalPages: 2,
				page: 2,
				hasPreviousPage: true,
				hasNextPage: false,
			});
			expect(filtered.items.map((item) => item.showId)).toEqual(["4"]);
			expect(
				vi.mocked(tmdb.getUpNextAvailability).mock.calls.map(([id]) => id),
			).toEqual(ids);
			expect(tmdb.getUpNextAvailability).toHaveBeenCalledWith("4", 2);
			await expect(
				service.getUserUpNext("did:plc:abc123", 99, 2, "title", "asc"),
			).resolves.toMatchObject({
				items: [{ showId: "3" }, { showId: "4" }],
				page: 2,
				pageSize: 2,
				total: 4,
				totalPages: 2,
				hasPreviousPage: true,
				hasNextPage: false,
			});
			await expect(
				service.getUserUpNext("did:plc:abc123", 0, 0, "title", "asc"),
			).resolves.toMatchObject({
				items: [{ showId: "1" }],
				page: 1,
				pageSize: 1,
				hasPreviousPage: false,
				hasNextPage: true,
			});
			mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
				watchCountry: "NL",
				streamingServiceIds: [],
			});
			await expect(
				service.getUserUpNext(
					"did:plc:abc123",
					9,
					1,
					"title",
					"asc",
					undefined,
					"mine",
				),
			).resolves.toMatchObject({ items: [], total: 0, totalPages: 0, page: 1 });
			// An explicit selection works even without saved subscriptions.
			const custom = await service.getUserUpNext(
				"did:plc:abc123",
				1,
				1,
				"title",
				"asc",
				undefined,
				"8,350",
			);
			expect(custom).toMatchObject({
				total: 2,
				totalPages: 2,
				hasNextPage: true,
			});
			expect(custom.items.map((item) => item.showId)).toEqual(["2"]);
			await expect(
				service.getUserUpNext(
					"did:plc:abc123",
					1,
					1,
					"title",
					"asc",
					undefined,
					"350",
				),
			).resolves.toMatchObject({ items: [], total: 0 });
			vi.mocked(tmdb.getUpNextAvailability).mockRejectedValue(
				new Error("TMDB offline"),
			);
			await expect(
				service.getUserUpNext("did:plc:abc123"),
			).resolves.toMatchObject({ total: 4 });
			await expect(
				service.getUserUpNext(
					"did:plc:abc123",
					1,
					8,
					"title",
					"asc",
					undefined,
					"mine",
				),
			).rejects.toThrow("TMDB offline");
		});

		it("warms in the TMDB background lane, but filters at a visitor's priority", async () => {
			mockPrismaService.$queryRaw.mockResolvedValue([
				upNextRow("1", { colors: { primary: "#1" } }),
			]);
			mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
				watchCountry: "NL",
				streamingServiceIds: [8],
			});
			const lanes: boolean[] = [];
			vi.mocked(tmdb.getUpNextAvailability).mockImplementation(async () => {
				lanes.push(isBackground());
				return { id: 1, results: {} };
			});

			await service.getUserUpNext("did:plc:abc123");
			await service.getUserUpNext(
				"did:plc:abc123",
				1,
				8,
				"title",
				"asc",
				undefined,
				"mine",
			);

			expect(lanes).toEqual([true, false]);
		});

		it("warms a bounded part of a long queue, from the returned page on", async () => {
			const ids = Array.from({ length: 120 }, (_, index) =>
				String(index).padStart(3, "0"),
			);
			mockPrismaService.$queryRaw.mockResolvedValue(
				ids.map((showId) => upNextRow(showId, { colors: { primary: "#1" } })),
			);
			const warmed = async (page: number) => {
				vi.mocked(tmdb.getUpNextAvailability).mockClear();
				const { total } = await service.getUserUpNext(
					"did:plc:abc123",
					page,
					20,
					"title",
					"asc",
				);
				expect(total).toBe(120);
				return vi
					.mocked(tmdb.getUpNextAvailability)
					.mock.calls.map(([showId]) => showId);
			};

			expect(await warmed(1)).toEqual(ids.slice(0, 50));
			expect(await warmed(3)).toEqual(ids.slice(40, 90));
			expect(await warmed(6)).toEqual(ids.slice(100));
		});

		it("reads a filtered queue in batches and stops at the first failure", async () => {
			mockPrismaService.$queryRaw.mockResolvedValue(
				Array.from({ length: 120 }, (_, index) =>
					upNextRow(String(index), { colors: { primary: "#1" } }),
				),
			);
			mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
				watchCountry: "NL",
				streamingServiceIds: [8],
			});
			const offer = {
				provider_id: 8,
				provider_name: "Netflix",
				logo_path: "",
				display_priority: 1,
			};
			let open = 0;
			let mostOpen = 0;
			vi.mocked(tmdb.getUpNextAvailability).mockImplementation(
				async (id): Promise<WatchProvidersResponse> => {
					mostOpen = Math.max(mostOpen, ++open);
					await new Promise((resolve) => setImmediate(resolve));
					open--;
					const results: WatchProvidersResponse["results"] = {};
					if (Number(id) % 2) results.NL = { link: "", flatrate: [offer] };
					return { id: Number(id), results };
				},
			);
			const filtered = () =>
				service.getUserUpNext(
					"did:plc:abc123",
					1,
					3,
					"lastWatched",
					"desc",
					undefined,
					"mine",
				);

			const result = await filtered();
			expect(result.total).toBe(60);
			expect(result.items.map((item) => item.showId)).toEqual(["1", "3", "5"]);
			expect(tmdb.getUpNextAvailability).toHaveBeenCalledTimes(120);
			expect(mostOpen).toBe(50);

			vi.mocked(tmdb.getUpNextAvailability)
				.mockClear()
				.mockRejectedValue(new Error("TMDB offline"));
			await expect(filtered()).rejects.toThrow("TMDB offline");
			expect(tmdb.getUpNextAvailability).toHaveBeenCalledTimes(50);
		});

		it("returns the unfiltered queue without waiting for availability", async () => {
			mockPrismaService.$queryRaw.mockResolvedValue([upNextRow("1")]);
			vi.spyOn(catalogue, "ensureShowHasColors").mockResolvedValue(null);
			vi.mocked(tmdb.getUpNextAvailability).mockReturnValue(
				new Promise(() => {}),
			);

			await expect(
				service.getUserUpNext("did:plc:abc123"),
			).resolves.toMatchObject({ total: 1 });
		});

		it("only reads for a viewer the PDS still has to accept", async () => {
			mockPrismaService.$queryRaw.mockResolvedValue([upNextRow("missing")]);
			vi.mocked(tmdb.getUpNextAvailability).mockClear();
			const colors = vi.spyOn(catalogue, "ensureShowHasColors").mockClear();
			const upNext = (readOnly: boolean) =>
				service.getUserUpNext(
					"did:plc:abc123",
					1,
					8,
					"lastWatched",
					"desc",
					undefined,
					undefined,
					readOnly,
				);

			await expect(upNext(true)).resolves.toMatchObject({ total: 1 });
			expect(colors).not.toHaveBeenCalled();
			expect(tmdb.getUpNextAvailability).not.toHaveBeenCalled();

			colors.mockResolvedValue(null);
			await upNext(false);
			expect(colors).toHaveBeenCalledOnce();
			expect(tmdb.getUpNextAvailability).toHaveBeenCalledOnce();
		});

		it("ranks an undated show below a dated one even when logged later", async () => {
			// show-1 was genuinely watched in 2024. show-2 is undated — the whole
			// show marked watched during onboarding, so its createdAt is today.
			// latestWatchedDate falls back to createdAt for show-2, so sorting on
			// that alone would put the undated show first (ADR 0037 forbids it).
			mockPrismaService.$queryRaw.mockResolvedValue([
				upNextRow("show-1", {
					watchedDate: new Date("2024-05-01"),
					createdAt: new Date("2024-05-01"),
				}),
				upNextRow("show-2", {
					watchedDate: null,
					createdAt: new Date("2026-09-19"),
				}),
			]);

			const desc = await service.getUserUpNext("did:plc:abc123");
			expect(desc.items.map((i) => i.showId)).toEqual(["show-1", "show-2"]);

			// "After every dated Watch" holds in both directions, so flipping the
			// sort order must not float the undated show to the top.
			const asc = await service.getUserUpNext(
				"did:plc:abc123",
				1,
				8,
				"lastWatched",
				"asc",
			);
			expect(asc.items.map((i) => i.showId)).toEqual(["show-1", "show-2"]);

			// The internal flag must not leak into the response.
			expect(desc.items[0]).not.toHaveProperty("isUndated");
		});

		it("reads colors again only for a Show whose colors are missing", async () => {
			const stored = { primary: "#111111", secondary: "#222222" };
			const extracted = { primary: "#333333" };
			mockPrismaService.$queryRaw.mockResolvedValue([
				upNextRow("stored", { colors: stored }),
				upNextRow("missing"),
				upNextRow("incomplete", { colors: {} }),
			]);
			const colors = vi
				.spyOn(catalogue, "ensureShowHasColors")
				.mockResolvedValueOnce(extracted as never)
				.mockResolvedValueOnce(null);

			const { items } = await service.getUserUpNext("did:plc:abc123");

			expect(colors.mock.calls).toEqual([["missing"], ["incomplete"]]);
			expect(items.map((item) => item.show.colors)).toEqual([
				stored,
				extracted,
				undefined,
			]);
		});
	});

	describe("getUserReleaseCalendar", () => {
		it("omits a watchlist series premiere already represented by episode releases", async () => {
			const show = {
				showId: "visionquest",
				title: "VisionQuest",
				firstAirDate: new Date("2026-10-13"),
			};
			mockPrismaService.trackedEpisode.groupBy.mockResolvedValue([
				{ showId: show.showId },
			]);
			mockPrismaService.episode.findMany.mockResolvedValue(
				[1, 2].map((episodeNumber) => ({
					showId: show.showId,
					seasonNumber: 1,
					episodeNumber,
					name: `Episode ${episodeNumber}`,
					airDate: new Date("2026-10-13"),
					season: { show },
				})),
			);
			const otherShow = {
				showId: "other-show",
				title: "Other Show",
				firstAirDate: new Date("2026-10-13"),
			};
			mockPrismaService.list.findFirst.mockResolvedValue({
				items: [
					{ mediaType: "show", show },
					{ mediaType: "show", show: otherShow },
				],
			});

			const result = await service.getUserReleaseCalendar("did:plc:viewer", {
				startDate: "2026-10-12",
				endDate: "2026-10-18",
			});

			expect(
				result.items
					.filter((item) => item.releaseKind === "episode")
					.map((item) => item.episodeNumber),
			).toEqual([1, 2]);
			expect(
				result.items
					.filter((item) => item.releaseKind === "show")
					.map((item) => item.showId),
			).toEqual([otherShow.showId]);
			expect(result.total).toBe(3);
		});

		it("should return upcoming tracked-show airings and future watchlist releases", async () => {
			// Mock tracked episodes to get the shows the user is watching
			mockPrismaService.trackedEpisode.groupBy.mockResolvedValue([
				{
					id: "tracked-1",
					showId: "show-1",
					seasonNumber: 1,
					episodeNumber: 2,
					watchedDate: new Date("2024-01-10T00:00:00.000Z"),
					createdAt: new Date("2024-01-10T00:00:00.000Z"),
				},
			]);

			// Mock episodes from watched shows with air dates in range
			mockPrismaService.episode.findMany.mockResolvedValue([
				{
					id: "episode-1",
					tmdbId: 101,
					showId: "show-1",
					seasonNumber: 2,
					episodeNumber: 5,
					name: "Broadcast Episode",
					airDate: new Date("2099-01-12T00:00:00.000Z"),
					overview: "Broadcast overview",
					season: {
						id: "season-1",
						show: {
							showId: "show-1",
							title: "Tracked Show",
							posterPath: "/tracked-show.jpg",
							backdropPath: "/tracked-show-backdrop.jpg",
							firstAirYear: 2024,
							firstAirDate: new Date("2024-01-01T00:00:00.000Z"),
							overview: "Tracked show overview",
							colors: { primary: "#111111" },
						},
					},
				},
			]);

			mockPrismaService.show.findUnique.mockResolvedValue({
				posterPath: "/tracked-show.jpg",
				colors: { primary: "#111111" },
			});

			mockPrismaService.list.findFirst.mockResolvedValue({
				items: [
					{
						mediaType: "movie",
						mediaId: "movie-1",
						movie: {
							movieId: "movie-1",
							title: "Future Movie",
							posterPath: "/future-movie.jpg",
							backdropPath: "/future-movie-backdrop.jpg",
							releaseDate: new Date("2099-01-10T00:00:00.000Z"),
							overview: "Movie overview",
							colors: { primary: "#222222" },
						},
						show: null,
					},
					{
						mediaType: "show",
						mediaId: "show-2",
						movie: null,
						show: {
							showId: "show-2",
							title: "Future Show",
							posterPath: "/future-show.jpg",
							backdropPath: "/future-show-backdrop.jpg",
							firstAirDate: new Date("2099-01-11T00:00:00.000Z"),
							overview: "Show overview",
							colors: { primary: "#333333" },
						},
					},
					{
						mediaType: "season",
						mediaId: "show-3",
						seasonNumber: 1,
						movie: null,
						show: {
							showId: "show-3",
							title: "Scoped Show",
							posterPath: "/scoped-show.jpg",
							backdropPath: "/scoped-show-backdrop.jpg",
							firstAirDate: new Date("2099-01-13T00:00:00.000Z"),
							overview: "Scoped show overview",
							colors: { primary: "#444444" },
						},
					},
				],
			});

			const result = await service.getUserReleaseCalendar("did:plc:abc123");
			expect(mockPrismaService.show.findUnique).not.toHaveBeenCalled();

			expect(result).toEqual({
				items: [
					{
						source: "watchlist",
						mediaType: "movie",
						releaseKind: "movie",
						releaseDate: "2099-01-10",
						title: "Future Movie",
						subtitle: "Watchlist movie release",
						overview: "Movie overview",
						posterPath: "/future-movie.jpg",
						backdropPath: "/future-movie-backdrop.jpg",
						movieId: "movie-1",
						colors: { primary: "#222222" },
					},
					{
						source: "watchlist",
						mediaType: "show",
						releaseKind: "show",
						releaseDate: "2099-01-11",
						title: "Future Show",
						subtitle: "Watchlist series release",
						overview: "Show overview",
						posterPath: "/future-show.jpg",
						backdropPath: "/future-show-backdrop.jpg",
						showId: "show-2",
						colors: { primary: "#333333" },
					},
					{
						source: "watching",
						mediaType: "show",
						releaseKind: "episode",
						releaseDate: "2099-01-12",
						title: "Tracked Show",
						subtitle: "S2 E5 · Broadcast Episode",
						overview: "Broadcast overview",
						posterPath: "/tracked-show.jpg",
						backdropPath: "/tracked-show-backdrop.jpg",
						showId: "show-1",
						seasonNumber: 2,
						episodeNumber: 5,
						colors: { primary: "#111111" },
					},
				],
				total: 3,
			});
		});
	});

	describe("getShowProgress", () => {
		it("reports unavailable progress from incomplete persisted metadata without TMDB repair", async () => {
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ showId: "123", seasonNumber: 1, episodeNumber: 1 },
			]);
			mockPrismaService.season.findMany.mockResolvedValue([]);
			mockPrismaService.episode.findMany.mockResolvedValue([]);
			const sync = vi
				.spyOn(catalogue, "syncShowMetadata")
				.mockResolvedValue(undefined);

			await expect(
				service.getShowProgress("did:plc:viewer", ["123"]),
			).resolves.toEqual([
				{
					showId: "123",
					hasWatches: true,
					episodesWatched: 1,
					episodesTotal: 0,
					state: "unavailable",
					remainingEpisodes: 0,
					percentage: 0,
					seasons: [],
				},
			]);
			expect(sync).not.toHaveBeenCalled();
		});

		it("deduplicates repeated watches when persisted progress is unavailable", async () => {
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ showId: "123", seasonNumber: 1, episodeNumber: 1 },
				{ showId: "123", seasonNumber: 1, episodeNumber: 1 },
			]);
			mockPrismaService.season.findMany.mockResolvedValue([]);
			mockPrismaService.episode.findMany.mockResolvedValue([]);

			await expect(
				service.getShowProgress("did:plc:viewer", ["123"]),
			).resolves.toEqual([
				{
					showId: "123",
					hasWatches: true,
					episodesWatched: 1,
					episodesTotal: 0,
					state: "unavailable",
					remainingEpisodes: 0,
					percentage: 0,
					seasons: [],
				},
			]);
		});

		it("checks each episode once for metadata across Seasons and keeps progress separate", async () => {
			let reads = 0;
			const seasons = [1, 2, 3].map((seasonNumber) => ({
				showId: "123",
				seasonNumber,
				episodeCount: 1,
			}));
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ showId: "123", seasonNumber: 2, episodeNumber: 1 },
			]);
			mockPrismaService.season.findMany.mockResolvedValue(seasons);
			mockPrismaService.episode.findMany.mockResolvedValue(
				seasons.map(({ seasonNumber }) => ({
					showId: "123",
					get seasonNumber() {
						reads++;
						return seasonNumber;
					},
					episodeNumber: 1,
					airDate: seasonNumber === 3 ? null : new Date(0),
				})),
			);
			const [progress] = await service.getShowProgress("viewer", ["123"]);
			expect(
				progress.seasons.map((s) => [s.episodesWatched, s.episodesTotal]),
			).toEqual([
				[0, 1],
				[1, 1],
				[0, 0],
			]);
			expect(reads).toBeLessThanOrEqual(6);
		});

		it("uses complete persisted metadata without TMDB fan-out", async () => {
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ showId: "123", seasonNumber: 1, episodeNumber: 1 },
				{ showId: "123", seasonNumber: 1, episodeNumber: 1 },
			]);
			mockPrismaService.season.findMany.mockResolvedValue([
				{ showId: "123", seasonNumber: 1, episodeCount: 3 },
			]);
			mockPrismaService.episode.findMany.mockResolvedValue([
				{
					showId: "123",
					seasonNumber: 1,
					episodeNumber: 1,
					airDate: new Date("2020-01-01"),
				},
				{
					showId: "123",
					seasonNumber: 1,
					episodeNumber: 2,
					airDate: new Date("2020-01-08"),
				},
				{
					showId: "123",
					seasonNumber: 1,
					episodeNumber: 3,
					airDate: new Date("2099-01-01"),
				},
			]);

			await expect(
				service.getShowProgress("did:plc:viewer", ["123"]),
			).resolves.toEqual([
				{
					showId: "123",
					hasWatches: true,
					episodesWatched: 1,
					episodesTotal: 2,
					state: "partial",
					remainingEpisodes: 1,
					percentage: 50,
					seasons: [
						{
							seasonNumber: 1,
							episodesWatched: 1,
							episodesTotal: 2,
							state: "partial",
							remainingEpisodes: 1,
							percentage: 50,
						},
					],
				},
			]);
			expect(mockFetch).not.toHaveBeenCalled();

			const incomplete = await service.getShowProgress("did:plc:viewer", [
				"456",
			]);
			expect(incomplete).toEqual([
				{
					showId: "456",
					hasWatches: false,
					episodesWatched: 0,
					episodesTotal: 0,
					state: "unavailable",
					remainingEpisodes: 0,
					percentage: 0,
					seasons: [],
				},
			]);
		});
	});
});
