import { mockEnvironment } from "../../test/env";
import { BackendEnv } from "../config/env.schema";
import { Test, type TestingModule } from "@nestjs/testing";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import type { MockInstance } from "vitest";
import { PosterColorsService } from "../movies/poster-colors.service";
import { PrismaService } from "../prisma/prisma.service";
import { isBackground, runInBackground } from "../tmdb/tmdb-pacer";
import { ShowCatalogueService } from "./show-catalogue.service";
import { ShowsTmdbService } from "./shows-tmdb.service";

const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("ShowCatalogueService", () => {
	let service: ShowCatalogueService;
	let module: TestingModule;

	const mockPrismaService = {
		show: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			update: vi.fn(),
		},
		season: {
			findFirst: vi.fn(),
			findMany: vi.fn(),
			upsert: vi.fn(),
		},
		episode: {
			createMany: vi.fn().mockResolvedValue({ count: 1 }),
			findFirst: vi.fn(),
			findMany: vi.fn(),
			upsert: vi.fn(),
			count: vi.fn(),
		},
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
		mockPrismaService.show.upsert.mockResolvedValue({ colors: null });
		mockPrismaService.season.findMany.mockResolvedValue([]);
		mockPrismaService.episode.findMany.mockResolvedValue([]);

		module = await Test.createTestingModule({
			providers: [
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

		service = module.get<ShowCatalogueService>(ShowCatalogueService);
	});

	describe("upsertShow", () => {
		it.each([true, false])(
			"preserves create and update metadata with optional fields present: %s",
			async (hasMetadata) => {
				const show = {
					id: 123,
					name: "Test Show",
					popularity: 1,
					vote_average: 7,
					vote_count: 10,
					...(hasMetadata
						? {
								poster_path: "/poster.jpg",
								backdrop_path: "/backdrop.jpg",
								first_air_date: "2024-06-15",
								overview: "A test show",
							}
						: {}),
				};

				mockPrismaService.show.upsert.mockResolvedValue({ colors: null });

				await service.upsertShow(show);

				const expected = {
					title: "Test Show",
					posterPath: hasMetadata ? "/poster.jpg" : null,
					backdropPath: hasMetadata ? "/backdrop.jpg" : null,
					firstAirYear: hasMetadata ? 2024 : null,
					firstAirDate: hasMetadata ? new Date("2024-06-15") : null,
					overview: hasMetadata ? "A test show" : null,
				};
				expect(mockPosterColors.refresh.mock.calls).toEqual([
					["show", "123", expected.posterPath, null],
				]);
				expect(mockPrismaService.show.upsert).toHaveBeenCalledWith({
					where: { showId: "123" },
					create: { showId: "123", ...expected },
					update: expected,
				});
			},
		);
	});

	describe("syncShowMetadata", () => {
		it("reads the show and its seasons from TMDB, not the TMDB cache", async () => {
			const showsTmdb = module.get(ShowsTmdbService);
			const getShow = vi.spyOn(showsTmdb, "getShowDetails").mockResolvedValue({
				id: 123,
				name: "Test Show",
				seasons: [{ season_number: 1 }],
			} as never);
			const getSeason = vi
				.spyOn(showsTmdb, "getSeasonDetails")
				.mockResolvedValue({ id: 1, name: "Season 1", episodes: [] } as never);
			mockPrismaService.season.upsert.mockResolvedValue({ id: "season-1" });

			await service.syncShowMetadata("123");

			expect(getShow).toHaveBeenCalledWith("123", { fresh: true });
			expect(getSeason).toHaveBeenCalledWith("123", 1, { fresh: true });
		});

		it.each([2, 1])(
			"batches new episodes and retries short inserts (%i of 2 inserted)",
			async (inserted) => {
				const tmdb = module.get(ShowsTmdbService);
				vi.spyOn(tmdb, "getShowDetails").mockResolvedValue({
					id: 123,
					name: "Fixture",
					seasons: [{ season_number: 1 }],
				} as never);
				vi.spyOn(tmdb, "getSeasonDetails").mockResolvedValue({
					episodes: [1, 2, 3, 4].map((n) => ({
						episode_number: n,
						id: n,
						name: String(n),
					})),
				} as never);
				mockPrismaService.season.upsert.mockResolvedValue({ id: "season-1" });
				mockPrismaService.episode.findMany.mockResolvedValue(
					[1, 2].map((n) => ({
						episodeNumber: n,
						tmdbId: n,
						name: n === 1 ? "1" : "Old",
						airDate: null,
						overview: null,
						stillPath: null,
					})),
				);
				mockPrismaService.episode.createMany.mockResolvedValueOnce({
					count: inserted,
				});
				await service.syncShowMetadata("123");
				expect(mockPrismaService.episode.createMany).toHaveBeenCalledWith({
					data: [
						expect.objectContaining({ episodeNumber: 3 }),
						expect.objectContaining({ episodeNumber: 4 }),
					],
					skipDuplicates: true,
				});
				expect(
					mockPrismaService.episode.upsert.mock.calls.map(
						([args]) => args.create.episodeNumber,
					),
				).toEqual(inserted === 2 ? [2] : [2, 3, 4]);
				expect(mockPrismaService.episode.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						update: expect.objectContaining({ name: "2" }),
					}),
				);
			},
		);

		it("should upsert the show before upserting seasons", async () => {
			mockPrismaService.season.findFirst.mockResolvedValue(null);
			mockPrismaService.show.upsert.mockResolvedValue({
				showId: "123",
				title: "Test Show",
			});
			mockPrismaService.season.upsert.mockResolvedValue({
				id: "season-1",
			});
			mockPrismaService.episode.upsert.mockResolvedValue({
				id: "episode-1",
			});

			mockFetch
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							id: 123,
							name: "Test Show",
							overview: "A test show",
							first_air_date: "2024-01-01",
							seasons: [
								{
									id: 10,
									season_number: 1,
									name: "Season 1",
									poster_path: "/season.jpg",
									air_date: "2024-01-01",
									episode_count: 1,
								},
							],
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							posters: [{ file_path: "/season.jpg", iso_639_1: "en" }],
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							id: 10,
							name: "Season 1",
							season_number: 1,
							episodes: [
								{
									id: 100,
									name: "Episode 1",
									episode_number: 1,
									still_path: "/episode.jpg",
									air_date: "2024-01-02",
									overview: "Episode overview",
								},
							],
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				});

			await service.syncShowMetadata("123");

			expect(mockPrismaService.show.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { showId: "123" },
				}),
			);
			expect(mockPrismaService.season.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						showId: "123",
						seasonNumber: 1,
					}),
				}),
			);
			expect(
				mockPrismaService.show.upsert.mock.invocationCallOrder[0],
			).toBeLessThan(
				mockPrismaService.season.upsert.mock.invocationCallOrder[0],
			);
		});
	});

	describe("a Show whose TMDB counts never match its Episodes", () => {
		// TMDB announces two Episodes and lists one.
		const mismatched = (episodeCount = 2, episodes = 1) => [
			{
				seasonNumber: 1,
				episodeCount,
				updatedAt: new Date(),
				_count: { episodes },
			},
		];
		const HOUR_MS = 60 * 60 * 1000;
		let getShow: MockInstance;
		let getSeason: MockInstance;

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ["Date", "Temporal"] });
			const tmdb = module.get(ShowsTmdbService);
			getShow = vi.spyOn(tmdb, "getShowDetails").mockResolvedValue({
				id: 123,
				name: "Fixture",
				seasons: [{ season_number: 1, episode_count: 2 }],
			} as never);
			getSeason = vi
				.spyOn(tmdb, "getSeasonDetails")
				.mockResolvedValue({ episodes: [] } as never);
			mockPrismaService.season.upsert.mockResolvedValue({ id: "season-1" });
			mockPrismaService.season.findMany.mockImplementation(async () =>
				mismatched(),
			);
			mockPrismaService.episode.findMany.mockResolvedValue([
				{ seasonNumber: 1, episodeNumber: 1 },
			]);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
		const saved = { episodes: [{ seasonNumber: 1, episodeNumber: 1 }] };

		it("is not fetched again for an hour after a complete sync", async () => {
			await service.syncShowMetadata("123", saved);
			later(HOUR_MS - 1);
			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(1);

			later(1);
			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(2);
		});

		it("is remembered when TMDB lists no Seasons at all", async () => {
			mockPrismaService.season.findMany.mockResolvedValue([]);
			await service.syncShowMetadata("123");
			await service.syncShowMetadata("123");
			expect(getShow).toHaveBeenCalledTimes(1);
		});

		it("is fetched at once when a stored count changes", async () => {
			await service.syncShowMetadata("123", saved);
			mockPrismaService.season.findMany.mockImplementation(async () =>
				mismatched(3),
			);
			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(2);
		});

		it("retries a partial sync on the next call", async () => {
			getSeason.mockRejectedValueOnce(new Error("TMDB is down"));
			await expect(service.syncShowMetadata("123", saved)).rejects.toThrow(
				"Could not synchronize seasons 1",
			);
			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(2);
		});

		const unstored = (episodeNumber: number) => ({
			episodes: [{ seasonNumber: 1, episodeNumber }],
		});

		it("looks up each missing Episode at once, and again after a minute", async () => {
			await service.syncShowMetadata("123", saved);
			await service.syncShowMetadata("123", unstored(2));
			expect(getShow).toHaveBeenCalledTimes(2);
			await service.syncShowMetadata("123", unstored(3));
			expect(getShow).toHaveBeenCalledTimes(3);

			later(59_999);
			await service.syncShowMetadata("123", unstored(2));
			await service.syncShowMetadata("123", unstored(3));
			expect(getShow).toHaveBeenCalledTimes(3);

			later(1);
			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(3);
			await service.syncShowMetadata("123", unstored(2));
			expect(getShow).toHaveBeenCalledTimes(4);
		});

		it("retries when looking up a missing Episode fails partly", async () => {
			await service.syncShowMetadata("123", saved);
			getSeason.mockRejectedValueOnce(new Error("TMDB is down"));
			await expect(
				service.syncShowMetadata("123", unstored(2)),
			).rejects.toThrow("Could not synchronize seasons 1");

			await service.syncShowMetadata("123", saved);
			expect(getShow).toHaveBeenCalledTimes(3);
		});

		it.each(["season", "episode"] as const)(
			"retries when the %s counts cannot be read after a sync",
			async (table) => {
				await service.syncShowMetadata("123", saved);
				const { findMany } = mockPrismaService[table];
				const stored = await findMany();
				findMany
					.mockResolvedValueOnce(stored)
					.mockRejectedValueOnce(new Error("database is down"));
				await expect(
					service.syncShowMetadata("123", unstored(2)),
				).rejects.toThrow("database is down");

				getShow.mockClear();
				await service.syncShowMetadata("123", saved);
				expect(getShow).toHaveBeenCalledTimes(1);
			},
		);

		describe("with a visitor and background work at the same moment", () => {
			/** Each lane's Season read waits until the test settles it. */
			const holdReads = () => {
				const lanes = {} as Record<
					"visitor" | "background",
					{ finish: () => void; fail: () => void }
				>;
				getSeason.mockImplementation(
					() =>
						new Promise((resolve, reject) => {
							lanes[isBackground() ? "background" : "visitor"] = {
								finish: () => resolve({ episodes: [] }),
								fail: () => reject(new Error("TMDB is down")),
							};
						}),
				);
				return lanes;
			};
			const startBoth = async (episodes = [2, 3]) => {
				const lanes = holdReads();
				const background = runInBackground(() =>
					service.syncShowMetadata("123", unstored(episodes[0])),
				);
				const visitor = service.syncShowMetadata("123", unstored(episodes[1]));
				await vi.waitFor(() =>
					expect(Object.keys(lanes).sort()).toEqual(["background", "visitor"]),
				);
				getSeason.mockResolvedValue({ episodes: [] });
				return { lanes, background, visitor };
			};

			it.each([
				["background", "visitor"],
				["visitor", "background"],
			] as const)(
				"leaves no hold when the %s sync fails after the %s sync finished",
				async (failing, finishing) => {
					await service.syncShowMetadata("123", saved);
					const both = await startBoth();
					both.lanes[finishing].finish();
					await both[finishing];
					both.lanes[failing].fail();
					await expect(both[failing]).rejects.toThrow("Could not synchronize");

					getShow.mockClear();
					await service.syncShowMetadata("123", saved);
					expect(getShow).toHaveBeenCalledTimes(1);
				},
			);

			it("keeps what both lanes looked up in one hold", async () => {
				const both = await startBoth();
				both.lanes.visitor.finish();
				await both.visitor;
				both.lanes.background.finish();
				await both.background;

				getShow.mockClear();
				for (const episodes of [saved, unstored(2), unstored(3)]) {
					await service.syncShowMetadata("123", episodes);
					await runInBackground(() =>
						service.syncShowMetadata("123", episodes),
					);
				}
				expect(getShow).not.toHaveBeenCalled();
			});

			it("lets a save through on the hold while a background lookup runs", async () => {
				await service.syncShowMetadata("123", saved);
				const lanes = holdReads();
				const background = runInBackground(() =>
					service.syncShowMetadata("123", unstored(2)),
				);
				await vi.waitFor(() => expect(lanes.background).toBeDefined());
				await service.syncShowMetadata("123", saved);
				expect(getShow).toHaveBeenCalledTimes(2);
				lanes.background.finish();
				await background;
			});
		});

		it("remembers a bounded number of missing Episodes", async () => {
			for (let episode = 2; episode <= 52; episode++) {
				await service.syncShowMetadata("123", unstored(episode));
			}
			expect(getShow).toHaveBeenCalledTimes(51);
			await service.syncShowMetadata("123", unstored(52));
			expect(getShow).toHaveBeenCalledTimes(51);
			// The oldest was forgotten, so it is looked up again.
			await service.syncShowMetadata("123", unstored(2));
			expect(getShow).toHaveBeenCalledTimes(52);
		});

		it("does not look up specials, which are never stored", async () => {
			const special = { episodes: [{ seasonNumber: 0, episodeNumber: 5 }] };
			await service.syncShowMetadata("123", special);
			later(60_000);
			await service.syncShowMetadata("123", special);
			expect(getShow).toHaveBeenCalledTimes(1);
		});
	});

	it("shares one sync between concurrent callers, and its failure", async () => {
		let fail!: (error: Error) => void;
		const getShow = vi
			.spyOn(module.get(ShowsTmdbService), "getShowDetails")
			.mockReturnValue(
				new Promise((_, reject) => {
					fail = reject;
				}),
			);
		const together = [1, 2].map(() => service.syncShowMetadata("123"));
		await vi.waitFor(() => expect(getShow).toHaveBeenCalled());
		const late = service.syncShowMetadata("123");
		await new Promise(setImmediate);
		fail(new Error("TMDB is down"));

		const results = await Promise.allSettled([...together, late]);
		expect(results.map((r) => r.status)).toEqual(Array(3).fill("rejected"));
		expect(getShow).toHaveBeenCalledTimes(1);
	});

	it("sends a read queued by background work at once when a visitor's sync needs it", async () => {
		vi.useFakeTimers({
			toFake: ["setTimeout", "clearTimeout", "Date", "Temporal"],
		});
		try {
			mockFetch.mockImplementation(async () => ({
				ok: true,
				status: 200,
				json: async () => ({ id: 123, name: "Fixture", seasons: [] }),
			}));
			const settle = () => new Promise(setImmediate);
			const showReads = () =>
				mockFetch.mock.calls.filter(([url]) => /\/tv\/123\?/.test(String(url)))
					.length;
			// Uses half of the burst: background work has to wait, a visitor does not.
			const tmdb = module.get(ShowsTmdbService);
			await Promise.all(
				[1, 2, 3, 4, 5].map((page) => tmdb.searchShows("busy", page)),
			);

			const background = runInBackground(() => service.syncShowMetadata("123"));
			await settle();
			expect(showReads()).toBe(0);

			// No time passes, so only a visitor's priority can send it.
			const visitor = service.syncShowMetadata("123");
			await settle();
			expect(showReads()).toBe(1);

			await vi.advanceTimersByTimeAsync(1_000);
			await Promise.all([background, visitor]);
			expect(showReads()).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	describe("getEpisodeContextLocal", () => {
		it("should move to the next aired episode across seasons", async () => {
			mockPrismaService.episode.count.mockResolvedValue(0);

			mockFetch
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ number_of_seasons: 3 }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							episodes: [{ episode_number: 10, season_number: 1 }],
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ episodes: [] }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							episodes: [
								{
									episode_number: 1,
									season_number: 3,
									air_date: "2024-01-02",
								},
							],
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				});

			const result = await service.getEpisodeContextLocal("123", 1, 10);

			expect(result).toEqual({
				previous: null,
				next: { seasonNumber: 3, episodeNumber: 1 },
			});
		});
	});
});
