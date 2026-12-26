import { mockEnvironment } from "../../test/env";
import { BackendEnv } from "../config/env.schema";
import { Test, type TestingModule } from "@nestjs/testing";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import { ColorExtractionService } from "../movies/color-extraction.service";
import { PrismaService } from "../prisma/prisma.service";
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
			updateManyAndReturn: vi.fn(),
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

	const mockColorExtractionService = {
		extractColorsFromPoster: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		mockFetch.mockReset();
		mockPrismaService.season.findMany.mockResolvedValue([]);
		mockPrismaService.episode.findMany.mockResolvedValue([]);

		module = await Test.createTestingModule({
			providers: [
				ShowCatalogueService,
				ShowsTmdbService,
				{ provide: PrismaService, useValue: mockPrismaService },
				{ provide: BackendEnv, useValue: mockBackendEnv },
				{
					provide: ColorExtractionService,
					useValue: mockColorExtractionService,
				},
			],
		}).compile();

		service = module.get<ShowCatalogueService>(ShowCatalogueService);
	});

	describe("upsertShow", () => {
		it.each([true, false])(
			"preserves create and update metadata with optional fields present: %s",
			async (hasMetadata) => {
				const colors = hasMetadata ? { primary: "#123456" } : null;
				mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
					colors,
				);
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

				await service.upsertShow(show);

				const expected = {
					title: "Test Show",
					posterPath: hasMetadata ? "/poster.jpg" : null,
					backdropPath: hasMetadata ? "/backdrop.jpg" : null,
					firstAirYear: hasMetadata ? 2024 : null,
					firstAirDate: hasMetadata ? new Date("2024-06-15") : null,
					overview: hasMetadata ? "A test show" : null,
					colors: colors ?? undefined,
				};
				expect(
					mockColorExtractionService.extractColorsFromPoster.mock.calls,
				).toEqual(hasMetadata ? [["/poster.jpg"]] : []);
				expect(mockPrismaService.show.upsert).toHaveBeenCalledWith({
					where: { showId: "123" },
					create: { showId: "123", ...expected },
					update: expected,
				});
			},
		);

		it("does not download the poster again when it is unchanged", async () => {
			const colors = {
				primary: "#ff0000",
				secondary: "#00ff00",
				accent: "#0000ff",
				muted: "#808080",
			};
			mockPrismaService.show.findUnique.mockResolvedValueOnce({
				posterPath: "/poster.jpg",
				colors,
			});

			mockPrismaService.show.updateManyAndReturn.mockResolvedValueOnce([
				{ showId: "123" },
			]);
			await service.upsertShow({
				id: 123,
				name: "Test Show",
				poster_path: "/poster.jpg",
				popularity: 1,
				vote_average: 7,
				vote_count: 10,
			});

			expect(
				mockColorExtractionService.extractColorsFromPoster,
			).not.toHaveBeenCalled();
			expect(mockPrismaService.show.updateManyAndReturn).toHaveBeenCalledWith({
				where: {
					showId: "123",
					posterPath: "/poster.jpg",
					colors: { equals: colors },
				},
				data: expect.objectContaining({ posterPath: "/poster.jpg", colors }),
			});
		});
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
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);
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
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);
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
