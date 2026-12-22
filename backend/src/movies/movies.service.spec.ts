// Repository routing is tested separately; these tests isolate public Watch behavior.
vi.mock("../privacy/watch-operation", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../privacy/watch-operation")>();
	const { Agent } = await import("@atproto/api");
	return {
		...actual,
		createWatchAgent: (session: ConstructorParameters<typeof Agent>[0]) =>
			new Agent(session),
	};
});
import { mockEnvironment } from "../../test/env";
import { BackendEnv } from "../config/env.schema";
import { Test, type TestingModule } from "@nestjs/testing";
import { Logger } from "@nestjs/common";
import { requestContext } from "../common/request-id";

// Mock PrismaService before importing MoviesService
vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

// Mock @atproto/api Agent
const mockGetRecord = vi.fn();
const mockApplyWrites = vi.fn();
const mockPutRecord = vi.fn();
const mockDeleteRecord = vi.fn();
vi.mock("@atproto/api", () => ({
	Agent: vi.fn().mockImplementation(function () {
		return {
			com: {
				atproto: {
					repo: {
						putRecord: mockPutRecord,
						getRecord: mockGetRecord,
						applyWrites: mockApplyWrites,
						deleteRecord: mockDeleteRecord,
					},
				},
			},
		};
	}),
}));

// Mock lexicon module. Hoisted so it exists when the (also-hoisted) factory
// reads $validate directly, before module-level consts would initialize.
const { mockValidateMovieRecord } = vi.hoisted(() => ({
	mockValidateMovieRecord: vi.fn(),
}));
vi.mock("../lexicons/xyz/opnshelf/movie", () => ({
	main: {
		build: vi.fn((data: Record<string, unknown>) => ({
			$type: "xyz.opnshelf.movie",
			...data,
		})),
	},
	$nsid: "xyz.opnshelf.movie",
	$validate: mockValidateMovieRecord,
}));

import { PrismaService } from "../prisma/prisma.service";
import { ColorExtractionService } from "./color-extraction.service";
import { MoviesTmdbService } from "./movies-tmdb.service";
import { MoviesService } from "./movies.service";

// Mock global fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("MoviesService", () => {
	let service: MoviesService;

	const mockPrismaService = {
		trackedMovie: {
			updateMany: vi.fn(),
			findMany: vi.fn(),
			groupBy: vi.fn(),
			findFirst: vi.fn(),
			upsert: vi.fn(),
			create: vi.fn(),
			delete: vi.fn(),
			deleteMany: vi.fn(),
		},
		movie: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			update: vi.fn(),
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
		mockPutRecord.mockReset();
		mockDeleteRecord.mockReset();
		mockValidateMovieRecord.mockReturnValue({ success: true });

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				MoviesService,
				MoviesTmdbService,
				{ provide: PrismaService, useValue: mockPrismaService },
				{ provide: BackendEnv, useValue: mockBackendEnv },
				{
					provide: ColorExtractionService,
					useValue: mockColorExtractionService,
				},
			],
		}).compile();

		service = module.get<MoviesService>(MoviesService);
	});

	describe("searchMovies", () => {
		it("should search movies from TMDB API", async () => {
			const mockResponse = {
				results: [{ id: 1, title: "Test Movie", release_date: "2024-01-01" }],
				total_pages: 1,
				total_results: 1,
			};
			mockFetch.mockResolvedValue({
				ok: true,
				json: () => Promise.resolve(mockResponse),
			});

			const result = await service.searchMovies("test");

			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining(
					"search/movie?api_key=test-api-key&query=test&page=1",
				),
				expect.anything(),
			);
			expect(result).toEqual(mockResponse);
		});

		it("should use custom page number", async () => {
			const mockResponse = { results: [], total_pages: 5, total_results: 100 };
			mockFetch.mockResolvedValue({
				ok: true,
				json: () => Promise.resolve(mockResponse),
			});

			await service.searchMovies("test", 3);

			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("&page=3"),
				expect.anything(),
			);
		});

		it("should encode query parameter", async () => {
			mockFetch.mockResolvedValue({
				ok: true,
				json: () => Promise.resolve({ results: [] }),
			});

			await service.searchMovies("test movie & stuff");

			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("query=test%20movie%20%26%20stuff"),
				expect.anything(),
			);
		});

		it("should throw error when TMDB API fails", async () => {
			mockFetch.mockResolvedValue({
				ok: false,
				status: 500,
			});

			await expect(service.searchMovies("test")).rejects.toThrow(
				"Failed to search movies",
			);
		});
	});

	describe("getWatchSuggestion", () => {
		it("suggests the earliest sequel, breaking release date ties by lower TMDB ID", async () => {
			const source = {
				id: 1,
				title: "First",
				release_date: "2020-01-01",
				belongs_to_collection: { id: 10 },
			};
			const parts = [
				{ id: 2, title: "Later", release_date: "2022-01-01" },
				{ id: 9, title: "Same day", release_date: "2021-01-01" },
				{ id: 8, title: "Next", release_date: "2021-01-01" },
				{ id: 11, title: "Also tied", release_date: "2021-01-01" },
				{ id: 3, title: "Last", release_date: "2023-01-01" },
			];
			mockFetch.mockImplementation(async (input: string | URL) => {
				const path = new URL(String(input)).pathname;
				if (path.endsWith("/videos") || path.endsWith("/recommendations"))
					return Response.json({ results: [] });
				if (path.endsWith("/collection/10")) return Response.json({ parts });
				if (path.endsWith("/movie/1")) return Response.json(source);
				return Response.json(
					parts.find((movie) => path.endsWith(`/movie/${movie.id}`)) ?? {},
				);
			});

			await expect(service.getWatchSuggestion("1")).resolves.toMatchObject({
				suggestion: { kind: "collection", movieId: "8" },
			});
		});

		it.each([
			{ sequelDate: "2021-01-01", kind: "collection", movieId: "2" },
			{ sequelDate: "2099-01-01", kind: "similar", movieId: "4" },
		])(
			"uses the released collection sequel first, then recommendations ($kind)",
			async ({ sequelDate, kind, movieId }) => {
				const source = {
					id: 1,
					title: "First",
					release_date: "2020-01-01",
					belongs_to_collection: { id: 10 },
				};
				const movies = [
					{ id: 2, title: "Second", release_date: sequelDate },
					{ id: 3, title: "Earlier", release_date: "2019-01-01" },
					{ id: 4, title: "Related", release_date: "2022-01-01" },
				];
				mockFetch.mockImplementation(async (input: string | URL) => {
					const path = new URL(String(input)).pathname;
					if (path.endsWith("/videos")) return Response.json({ results: [] });
					if (path.endsWith("/collection/10"))
						return Response.json({ parts: [movies[1], movies[0], source] });
					if (path.endsWith("/recommendations"))
						return Response.json({
							results: [
								source,
								{ id: 5, title: "Upcoming", release_date: "2099-01-01" },
								movies[2],
							],
						});
					if (path.endsWith("/movie/1")) return Response.json(source);
					const detail = movies.find((movie) =>
						path.endsWith(`/movie/${movie.id}`),
					);
					return detail
						? Response.json({ ...detail, runtime: 102 })
						: new Response(null, { status: 404 });
				});
				await expect(service.getWatchSuggestion("1")).resolves.toMatchObject({
					suggestion: { kind, movieId, runtime: 102 },
				});
			},
		);
	});

	describe("getMovieCollection", () => {
		const current = {
			id: 2,
			title: "Second",
			popularity: 1,
			vote_average: 1,
			vote_count: 1,
			belongs_to_collection: { id: 10, name: "Example Collection" },
		};
		const respondWith = (parts: unknown[] | undefined) =>
			mockFetch.mockImplementation(async () =>
				parts
					? Response.json({ id: 10, name: "Example Collection", parts })
					: new Response(null, { status: 500 }),
			);

		it("gives up on a slow lookup so the page is not held back", async () => {
			vi.useFakeTimers();
			try {
				mockFetch.mockImplementation(() => new Promise(() => {}));
				const result = service.getMovieCollection(current);
				await vi.advanceTimersByTimeAsync(2500);
				await expect(result).resolves.toBeUndefined();
			} finally {
				vi.useRealTimers();
			}
		});

		it("lists the collection in release order, undated movies last", async () => {
			respondWith([
				{ id: 4, title: "Announced", release_date: "" },
				{ id: 3, title: "Third", release_date: "2024-05-01" },
				{ id: 2, title: "Second", release_date: "2021-01-01" },
				{
					id: 1,
					title: "First",
					release_date: "2020-01-01",
					poster_path: "/1",
				},
			]);

			await expect(service.getMovieCollection(current)).resolves.toEqual({
				id: 10,
				name: "Example Collection",
				movies: [
					{
						id: 1,
						title: "First",
						release_date: "2020-01-01",
						poster_path: "/1",
					},
					{ id: 2, title: "Second", release_date: "2021-01-01" },
					{ id: 3, title: "Third", release_date: "2024-05-01" },
					{ id: 4, title: "Announced" },
				],
			});
		});

		it.each([
			[
				"the movie stands alone",
				{ ...current, belongs_to_collection: null },
				[],
			],
			[
				"it is the collection's only movie",
				current,
				[{ id: 2, title: "Second" }],
			],
			["TMDB can't return the collection", current, undefined],
		])("returns nothing when %s", async (_case, movie, parts) => {
			respondWith(parts);

			await expect(service.getMovieCollection(movie)).resolves.toBeUndefined();
		});
	});

	describe("getMovieDetails", () => {
		it("should get movie details from TMDB API with ranked trailer", async () => {
			const mockMovie = {
				id: 123,
				title: "Test Movie",
				overview: "A test movie",
				release_date: "2024-01-01",
				poster_path: "/poster.jpg",
			};
			mockFetch
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve(mockMovie),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							results: [
								{
									id: "teaser-1",
									key: "teaser-key",
									name: "Teaser",
									site: "YouTube",
									type: "Teaser",
									official: true,
								},
								{
									id: "trailer-1",
									key: "trailer-key",
									name: "Official Trailer",
									site: "YouTube",
									type: "Trailer",
									official: true,
									published_at: "2024-01-02T00:00:00.000Z",
								},
							],
						}),
				});

			const result = await service.getMovieDetails("123");

			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("/movie/123?api_key=test-api-key"),
				expect.anything(),
			);
			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("/movie/123/videos?api_key=test-api-key"),
				expect.anything(),
			);
			expect(result).toEqual({
				...mockMovie,
				trailer: {
					id: "trailer-1",
					key: "trailer-key",
					name: "Official Trailer",
					site: "YouTube",
					type: "Trailer",
					official: true,
					published_at: "2024-01-02T00:00:00.000Z",
					sourceMediaType: "movie",
				},
			});
		});

		it("should throw error when movie not found", async () => {
			mockFetch
				.mockResolvedValueOnce({
					ok: false,
					status: 404,
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.resolve({ results: [] }),
				});

			await expect(service.getMovieDetails("999999")).rejects.toThrow(
				"Movie not found",
			);
		});

		it("should ignore non-youtube videos", async () => {
			mockFetch
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							id: 123,
							title: "Test Movie",
						}),
				})
				.mockResolvedValueOnce({
					ok: true,
					json: () =>
						Promise.resolve({
							results: [
								{
									id: "vimeo-1",
									key: "vimeo-key",
									name: "Vimeo Trailer",
									site: "Vimeo",
									type: "Trailer",
								},
							],
						}),
				});

			const result = await service.getMovieDetails("123");

			expect(result.trailer).toBeUndefined();
		});
	});

	describe("getMovieByTMDBId", () => {
		it("should return movie from database", async () => {
			const mockMovie = {
				movieId: "123",
				title: "Test Movie",
				posterPath: "/poster.jpg",
				releaseYear: 2024,
			};
			mockPrismaService.movie.findUnique.mockResolvedValue(mockMovie);

			const result = await service.getMovieByTMDBId("123");

			expect(result).toEqual(mockMovie);
			expect(mockPrismaService.movie.findUnique).toHaveBeenCalledWith({
				where: { movieId: "123" },
			});
		});

		it("should return null when movie not in database", async () => {
			mockPrismaService.movie.findUnique.mockResolvedValue(null);

			const result = await service.getMovieByTMDBId("999");

			expect(result).toBeNull();
		});
	});

	describe("upsertMovie", () => {
		it("should upsert movie with full data", async () => {
			const movieData = {
				id: 123,
				title: "Test Movie",
				poster_path: "/poster.jpg",
				backdrop_path: "/backdrop.jpg",
				release_date: "2024-06-15",
				overview: "A great test movie",
				popularity: 100.5,
				vote_average: 8.5,
				vote_count: 1500,
			};
			const mockUpsertedMovie = {
				movieId: "123",
				title: "Test Movie",
				posterPath: "/poster.jpg",
				backdropPath: "/backdrop.jpg",
				releaseYear: 2024,
				releaseDate: new Date("2024-06-15"),
				overview: "A great test movie",
			};
			const mockColors = {
				primary: "#ff0000",
				secondary: "#00ff00",
				accent: "#0000ff",
				muted: "#808080",
			};
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				mockColors,
			);
			mockPrismaService.movie.upsert.mockResolvedValue(mockUpsertedMovie);

			const result = await service.upsertMovie(movieData);

			expect(
				mockColorExtractionService.extractColorsFromPoster,
			).toHaveBeenCalledWith("/poster.jpg");
			expect(result).toEqual(mockUpsertedMovie);
			expect(mockPrismaService.movie.upsert).toHaveBeenCalledWith({
				where: { movieId: "123" },
				create: expect.objectContaining({
					movieId: "123",
					title: "Test Movie",
					posterPath: "/poster.jpg",
					backdropPath: "/backdrop.jpg",
					releaseYear: 2024,
					overview: "A great test movie",
					colors: mockColors,
				}),
				update: expect.objectContaining({
					title: "Test Movie",
					posterPath: "/poster.jpg",
					backdropPath: "/backdrop.jpg",
					releaseYear: 2024,
					overview: "A great test movie",
				}),
			});
		});

		it("should handle movie without release date", async () => {
			const movieData = {
				id: 456,
				title: "Movie Without Date",
				poster_path: undefined,
				backdrop_path: undefined,
				release_date: undefined,
				overview: "No release date",
				popularity: 50.0,
				vote_average: 7.0,
				vote_count: 100,
			};
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);
			mockPrismaService.movie.upsert.mockResolvedValue({
				movieId: "456",
				title: "Movie Without Date",
				posterPath: null,
				backdropPath: null,
				releaseYear: null,
				releaseDate: null,
				overview: "No release date",
			});

			await service.upsertMovie(movieData);

			expect(
				mockColorExtractionService.extractColorsFromPoster,
			).toHaveBeenCalledWith(null);
			expect(mockPrismaService.movie.upsert).toHaveBeenCalledWith({
				where: { movieId: "456" },
				create: expect.objectContaining({
					releaseYear: null,
					releaseDate: null,
				}),
				update: expect.objectContaining({
					releaseYear: null,
					releaseDate: null,
				}),
			});
		});

		it("should handle movie with empty release date string", async () => {
			const movieData = {
				id: 789,
				title: "Movie With Empty Date",
				poster_path: undefined,
				backdrop_path: undefined,
				release_date: "",
				overview: undefined,
				popularity: 25.0,
				vote_average: 6.5,
				vote_count: 50,
			};
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);
			mockPrismaService.movie.upsert.mockResolvedValue({
				movieId: "789",
				title: "Movie With Empty Date",
			});

			await service.upsertMovie(movieData);

			expect(mockPrismaService.movie.upsert).toHaveBeenCalledWith({
				where: { movieId: "789" },
				create: expect.objectContaining({
					releaseYear: null,
					releaseDate: null,
				}),
				update: expect.objectContaining({
					releaseYear: null,
					releaseDate: null,
				}),
			});
		});

		it("should update stored colors when extraction returns a new palette", async () => {
			const movieData = {
				id: 321,
				title: "Color Refresh Movie",
				poster_path: "/poster-refresh.jpg",
				backdrop_path: undefined,
				release_date: "2025-01-01",
				overview: "Refresh colors",
				popularity: 75.0,
				vote_average: 7.8,
				vote_count: 500,
			};
			const mockColors = {
				primary: "#60a5fa",
				secondary: "#818cf8",
				accent: "#c084fc",
				muted: "#94a3b8",
			};

			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				mockColors,
			);
			mockPrismaService.movie.upsert.mockResolvedValue({
				movieId: "321",
				title: "Color Refresh Movie",
			});

			await service.upsertMovie(movieData);

			expect(mockPrismaService.movie.upsert).toHaveBeenCalledWith({
				where: { movieId: "321" },
				create: expect.objectContaining({
					colors: mockColors,
				}),
				update: expect.objectContaining({
					colors: mockColors,
				}),
			});
		});
	});

	describe("ensureMovieHasColors", () => {
		it("should return existing colors when movie already has them", async () => {
			const existingColors = {
				primary: "#ff0000",
				secondary: "#00ff00",
				accent: "#0000ff",
				muted: "#808080",
			};
			mockPrismaService.movie.findUnique.mockResolvedValue({
				posterPath: "/poster.jpg",
				colors: existingColors,
			});

			const result = await service.ensureMovieHasColors("123");

			expect(result).toEqual(existingColors);
			expect(
				mockColorExtractionService.extractColorsFromPoster,
			).not.toHaveBeenCalled();
		});

		it("should extract and save colors when movie has no colors", async () => {
			const newColors = {
				primary: "#ff0000",
				secondary: "#00ff00",
				accent: "#0000ff",
				muted: "#808080",
			};
			mockPrismaService.movie.findUnique.mockResolvedValue({
				posterPath: "/poster.jpg",
				colors: null,
			});
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				newColors,
			);

			const result = await service.ensureMovieHasColors("456");

			expect(
				mockColorExtractionService.extractColorsFromPoster,
			).toHaveBeenCalledWith("/poster.jpg");
			expect(result).toEqual(newColors);
		});

		it("should return null when movie not found", async () => {
			mockPrismaService.movie.findUnique.mockResolvedValue(null);

			const result = await service.ensureMovieHasColors("999");

			expect(result).toBeNull();
		});

		it("should handle color extraction failure gracefully", async () => {
			mockPrismaService.movie.findUnique.mockResolvedValue({
				posterPath: "/poster.jpg",
				colors: null,
			});
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);

			const result = await service.ensureMovieHasColors("123");

			expect(result).toBeNull();
		});
	});

	describe("markWatched", () => {
		it("reports an unconfirmed socket failure without retrying or copying the error", async () => {
			const logger = vi
				.spyOn(Logger.prototype, "warn")
				.mockImplementation(() => {});
			try {
				const cause = Object.assign(new Error("private socket details"), {
					code: "UND_ERR_SOCKET",
				});
				const error = new Error("private upstream body", { cause });
				mockPutRecord.mockRejectedValueOnce(error);
				await expect(
					requestContext.run({ requestId: "request-123" }, () =>
						service.markWatched(
							"did:plc:abc123",
							{ did: "did:plc:abc123" },
							"123",
						),
					),
				).rejects.toBe(error);
				expect(mockPutRecord).toHaveBeenCalledOnce();
				expect(logger.mock.calls).toEqual([
					[
						JSON.stringify({
							event: "watch_write.pds_failure",
							operation: "movie.mark_watched",
							requestId: "request-123",
							failure: "socket_disconnected",
							outcome: "unconfirmed",
						}),
					],
				]);
			} finally {
				logger.mockRestore();
			}
		});

		it("reports a PDS rate limit without retrying the Watch write", async () => {
			mockPutRecord.mockRejectedValueOnce(
				Object.assign(new Error("upstream private details"), { status: 429 }),
			);
			await expect(
				service.markWatched("did:plc:abc123", { did: "did:plc:abc123" }, "123"),
			).rejects.toMatchObject({
				status: 429,
				message: "Too many writes to your repository. Try again later.",
			});
			expect(mockPutRecord).toHaveBeenCalledTimes(1);
		});

		it("should create AT Protocol record with unique rkey and return record info", async () => {
			const mockSession = { did: "did:plc:abc123" };
			const mockPutRecordResponse = {
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
					cid: "cid123",
				},
			};

			mockPutRecord.mockResolvedValue(mockPutRecordResponse);

			const result = await service.markWatched(
				"did:plc:abc123",
				mockSession,
				"123",
			);

			expect(mockPutRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.movie",
				rkey: expect.stringMatching(/^[a-z0-9]+$/),
				record: expect.objectContaining({
					$type: "xyz.opnshelf.movie",
					movieId: "123",
					source: "tmdb",
				}),
				validate: false,
			});
			expect(result.rkey).toMatch(/^[a-z0-9]+$/);
			expect(result.record).toMatchObject({
				$type: "xyz.opnshelf.movie",
				movieId: "123",
				source: "tmdb",
			});
		});

		it("should use custom watchedAt when provided", async () => {
			const mockSession = { did: "did:plc:abc123" };
			const customDate = "2024-01-15T10:30:00Z";
			const mockPutRecordResponse = {
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
					cid: "cid123",
				},
			};

			mockPutRecord.mockResolvedValue(mockPutRecordResponse);

			await service.markWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				customDate,
			);

			expect(mockPutRecord).toHaveBeenCalledWith(
				expect.objectContaining({
					record: expect.objectContaining({
						watchedAt: expect.stringContaining("2024-01-15"),
					}),
				}),
			);
		});

		it("omits watchedAt when an undated Watch is requested", async () => {
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.movie/rkey",
					cid: "cid",
				},
			});

			const result = await service.markWatched(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"123",
				null,
			);

			expect(result.record).not.toHaveProperty("watchedAt");
			expect(mockPutRecord.mock.calls[0][0].record).not.toHaveProperty(
				"watchedAt",
			);
		});
	});

	describe("unmarkWatched", () => {
		beforeEach(() => {
			mockPrismaService.trackedMovie.findFirst = vi.fn();
			mockPrismaService.trackedMovie.findMany = vi.fn();
		});

		it("should delete latest AT Protocol record in latest mode", async () => {
			const mockSession = { did: "did:plc:abc123" };
			const latestWatch = {
				id: "tracked-1",
				rkey: "movie-123-1234567890",
				movieId: "123",
			};

			mockPrismaService.trackedMovie.findFirst.mockResolvedValue(latestWatch);
			mockDeleteRecord.mockResolvedValue({});

			const result = await service.unmarkWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"latest",
			);

			expect(mockPrismaService.trackedMovie.findFirst).toHaveBeenCalledWith({
				where: { userDid: "did:plc:abc123", movieId: "123" },
				orderBy: [
					{ watchedDate: { sort: "desc", nulls: "last" } },
					{ createdAt: "desc" },
				],
			});
			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.movie",
				rkey: "movie-123-1234567890",
			});
			expect(mockPrismaService.trackedMovie.deleteMany).toHaveBeenCalledWith({
				where: {
					userDid: "did:plc:abc123",
					rkey: "movie-123-1234567890",
				},
			});
			expect(result).toEqual({
				movieId: "123",
				mode: "latest",
				rkey: "movie-123-1234567890",
			});
		});

		it("should delete all AT Protocol records in all mode", async () => {
			const mockSession = { did: "did:plc:abc123" };
			const allWatches = [
				{ id: "tracked-1", rkey: "movie-123-1234567890", movieId: "123" },
				{ id: "tracked-2", rkey: "movie-123-1234567880", movieId: "123" },
			];

			mockPrismaService.trackedMovie.findMany.mockResolvedValue(allWatches);
			mockDeleteRecord.mockResolvedValue({});

			const result = await service.unmarkWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"all",
			);

			expect(mockPrismaService.trackedMovie.findMany).toHaveBeenCalledWith({
				where: { userDid: "did:plc:abc123", movieId: "123" },
				orderBy: [
					{ watchedDate: { sort: "desc", nulls: "last" } },
					{ createdAt: "desc" },
				],
			});
			expect(mockDeleteRecord).toHaveBeenCalledTimes(2);
			expect(mockPrismaService.trackedMovie.deleteMany).toHaveBeenCalledTimes(
				2,
			);
			expect(mockDeleteRecord).toHaveBeenNthCalledWith(1, {
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.movie",
				rkey: "movie-123-1234567890",
			});
			expect(mockDeleteRecord).toHaveBeenNthCalledWith(2, {
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.movie",
				rkey: "movie-123-1234567880",
			});
			expect(result).toEqual({
				movieId: "123",
				mode: "all",
				deletedCount: 2,
			});
		});

		it("should ignore missing PDS records in all mode without warning", async () => {
			const mockSession = { did: "did:plc:abc123" };
			const allWatches = [
				{ id: "tracked-1", rkey: "movie-123-1234567890", movieId: "123" },
			];
			const warnSpy = vi.spyOn(
				(
					service as unknown as {
						logger: { warn: (...args: unknown[]) => void };
					}
				).logger,
				"warn",
			);

			mockPrismaService.trackedMovie.findMany.mockResolvedValue(allWatches);
			mockDeleteRecord.mockRejectedValue(new Error("RecordNotFound"));

			const result = await service.unmarkWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"all",
			);

			expect(result).toEqual({
				movieId: "123",
				mode: "all",
				deletedCount: 1,
			});
			expect(warnSpy).not.toHaveBeenCalled();
			expect(mockPrismaService.trackedMovie.deleteMany).toHaveBeenCalledWith({
				where: {
					userDid: "did:plc:abc123",
					rkey: "movie-123-1234567890",
				},
			});
		});

		it("attempts the full batch but preserves rows for transient failures", async () => {
			const transient = new Error("network unavailable");
			mockPrismaService.trackedMovie.findMany.mockResolvedValue([
				{ id: "1", rkey: "success", movieId: "123" },
				{ id: "2", rkey: "missing", movieId: "123" },
				{ id: "3", rkey: "transient", movieId: "123" },
			]);
			mockDeleteRecord
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce({ status: 404 })
				.mockRejectedValueOnce(transient);

			await expect(
				service.unmarkWatched(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"123",
					"all",
				),
			).rejects.toBe(transient);

			expect(mockDeleteRecord).toHaveBeenCalledTimes(3);
			expect(mockPrismaService.trackedMovie.deleteMany.mock.calls).toEqual([
				[{ where: { userDid: "did:plc:abc123", rkey: "success" } }],
				[{ where: { userDid: "did:plc:abc123", rkey: "missing" } }],
			]);
		});

		it("preserves the latest local row when the PDS delete fails", async () => {
			mockPrismaService.trackedMovie.findFirst.mockResolvedValue({
				id: "1",
				rkey: "rk1",
				movieId: "123",
			});
			mockDeleteRecord.mockRejectedValue(new Error("network unavailable"));

			await expect(
				service.unmarkWatched(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"123",
					"latest",
				),
			).rejects.toThrow("network unavailable");
			expect(mockPrismaService.trackedMovie.deleteMany).not.toHaveBeenCalled();
		});

		it("should return empty result when no watch record found in latest mode", async () => {
			const mockSession = { did: "did:plc:abc123" };

			mockPrismaService.trackedMovie.findFirst.mockResolvedValue(null);

			const result = await service.unmarkWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"latest",
			);

			expect(result).toEqual({ movieId: "123", mode: "latest" });
		});
	});

	describe("removeTrackedMovieById", () => {
		const session = { did: "did:plc:abc123" };

		it("deletes the record and the local row", async () => {
			mockPrismaService.trackedMovie.findFirst.mockResolvedValue({
				id: "tm1",
				rkey: "rk1",
			});
			mockDeleteRecord.mockResolvedValue({});
			mockPrismaService.trackedMovie.deleteMany.mockResolvedValue({
				count: 0,
			});

			await service.removeTrackedMovieById("did:plc:abc123", session, "tm1");

			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.movie",
				rkey: "rk1",
			});
			expect(mockPrismaService.trackedMovie.deleteMany).toHaveBeenCalledWith({
				where: { id: "tm1" },
			});
		});

		it("succeeds without writing when the entry is already gone", async () => {
			mockPrismaService.trackedMovie.findFirst.mockResolvedValue(null);

			await expect(
				service.removeTrackedMovieById("did:plc:abc123", session, "tm1"),
			).resolves.toBeUndefined();
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(mockPrismaService.trackedMovie.deleteMany).not.toHaveBeenCalled();
		});
	});

	describe("indexTrackedMovie", () => {
		beforeEach(() => {
			mockPrismaService.trackedMovie.create = vi.fn();
		});

		it("should create tracked movie with movie details", async () => {
			const mockMovieDetails = {
				id: 123,
				title: "Test Movie",
				poster_path: "/poster.jpg",
				backdrop_path: "/backdrop.jpg",
				release_date: "2024-01-01",
				overview: "A test movie",
			};
			const mockUpsertedMovie = {
				movieId: "123",
				title: "Test Movie",
				posterPath: "/poster.jpg",
			};
			const mockTrackedMovie = {
				id: "tracked-1",
				uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
				rkey: "movie-123-1234567890",
				cid: "cid123",
				userDid: "did:plc:abc123",
				movieId: "123",
				status: "watched",
				watchedDate: new Date("2024-01-15"),
				movie: mockUpsertedMovie,
			};

			mockFetch.mockResolvedValue({
				ok: true,
				json: () => Promise.resolve(mockMovieDetails),
			});
			mockPrismaService.movie.upsert.mockResolvedValue(mockUpsertedMovie);
			mockPrismaService.trackedMovie.upsert.mockResolvedValue(mockTrackedMovie);

			const result = await service.indexTrackedMovie(
				"at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
				"cid123",
				"movie-123-1234567890",
				"did:plc:abc123",
				"123",
				"2024-01-15T10:00:00Z",
			);

			expect(mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("/movie/123?api_key=test-api-key"),
				expect.anything(),
			);
			expect(mockPrismaService.movie.upsert).toHaveBeenCalled();
			// Indexing upserts on the repository-qualified rkey (idempotent re-import),
			// matching the firehose ingester's owner-qualified identity.
			expect(mockPrismaService.trackedMovie.upsert).toHaveBeenCalledWith({
				where: {
					userDid_rkey: {
						userDid: "did:plc:abc123",
						rkey: "movie-123-1234567890",
					},
				},
				create: expect.objectContaining({
					uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
					rkey: "movie-123-1234567890",
					cid: "cid123",
					userDid: "did:plc:abc123",
					movieId: "123",
					status: "watched",
				}),
				update: expect.objectContaining({
					uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
					cid: "cid123",
					status: "watched",
				}),
				include: { movie: true },
			});
			expect(result).toEqual(mockTrackedMovie);
		});

		it("indexes a Watch without watchedAt as undated", async () => {
			mockFetch.mockResolvedValue({
				ok: true,
				json: () => Promise.resolve({ id: 123, title: "Test Movie" }),
			});
			mockPrismaService.movie.upsert.mockResolvedValue({ movieId: "123" });
			mockPrismaService.trackedMovie.upsert.mockResolvedValue({});

			await service.indexTrackedMovie(
				"at://did:plc:abc123/xyz.opnshelf.movie/rkey",
				"cid",
				"rkey",
				"did:plc:abc123",
				"123",
				undefined,
			);

			expect(mockPrismaService.trackedMovie.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({ watchedDate: null }),
					update: expect.objectContaining({ watchedDate: null }),
				}),
			);
		});

		it("keeps a deterministic shared watch rkey distinct across repositories", async () => {
			mockFetch.mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						id: 123,
						title: "Test Movie",
						release_date: "2024-01-01",
					}),
			});
			mockPrismaService.movie.upsert.mockResolvedValue({ movieId: "123" });
			mockPrismaService.trackedMovie.upsert.mockResolvedValue({});

			for (const userDid of ["did:plc:owner-a", "did:plc:owner-b"]) {
				await service.indexTrackedMovie(
					`at://${userDid}/xyz.opnshelf.movie/movie-123-import-1`,
					"cid",
					"movie-123-import-1",
					userDid,
					"123",
					"2024-01-15T10:00:00Z",
				);
			}

			expect(mockPrismaService.trackedMovie.upsert).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					where: {
						userDid_rkey: {
							userDid: "did:plc:owner-a",
							rkey: "movie-123-import-1",
						},
					},
				}),
			);
			expect(mockPrismaService.trackedMovie.upsert).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					where: {
						userDid_rkey: {
							userDid: "did:plc:owner-b",
							rkey: "movie-123-import-1",
						},
					},
				}),
			);
		});

		it("indexes a Watch of a stored movie while TMDB is unavailable", async () => {
			vi.spyOn(service, "getMovieDetails").mockRejectedValueOnce(
				new Error("TMDB rate limited"),
			);
			mockPrismaService.movie.findUnique.mockResolvedValueOnce({
				movieId: "123",
			});
			mockPrismaService.movie.upsert.mockClear();
			mockPrismaService.trackedMovie.upsert.mockResolvedValue({});

			await service.indexTrackedMovie(
				"at://did:plc:abc123/xyz.opnshelf.movie/rkey",
				"cid",
				"rkey",
				"did:plc:abc123",
				"123",
				undefined,
			);

			expect(mockPrismaService.movie.upsert).not.toHaveBeenCalled();
			expect(mockPrismaService.trackedMovie.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({ movieId: "123" }),
				}),
			);
		});

		it("should throw error when TMDB API fails for a movie that is not stored", async () => {
			mockPrismaService.movie.findUnique.mockResolvedValueOnce(null);
			mockFetch.mockResolvedValue({
				ok: false,
				status: 404,
			});

			await expect(
				service.indexTrackedMovie(
					"at://did:plc:abc123/xyz.opnshelf.movie/movie-123-1234567890",
					"cid123",
					"movie-123-1234567890",
					"did:plc:abc123",
					"123",
					"2024-01-15T10:00:00Z",
				),
			).rejects.toThrow("Movie not found");
		});
	});

	describe("getUserMovieWatchCounts", () => {
		it("counts each movie's Watches without loading the movies", async () => {
			mockPrismaService.trackedMovie.groupBy.mockResolvedValue([
				{ movieId: "550", _count: { _all: 2 } },
				{ movieId: "680", _count: { _all: 1 } },
			]);

			await expect(
				service.getUserMovieWatchCounts("did:plc:abc123"),
			).resolves.toEqual([
				{ movieId: "550", watchCount: 2 },
				{ movieId: "680", watchCount: 1 },
			]);
			expect(mockPrismaService.trackedMovie.groupBy).toHaveBeenCalledWith({
				by: ["movieId"],
				where: { userDid: "did:plc:abc123" },
				_count: { _all: true },
			});
		});
	});

	describe("getUserMovies", () => {
		it("groups interleaved movies while keeping the newest representative and colors", async () => {
			const colors = { primary: "#112233", secondary: "#445566" };
			const mockTrackedMovies = [
				{
					id: "tracked-1",
					movieId: "123",
					watchedDate: new Date("2024-01-15"),
					movie: { title: "Movie 1", colors },
				},
				{
					id: "tracked-3",
					movieId: "456",
					watchedDate: new Date("2024-01-12"),
					movie: { title: "Movie 2" },
				},
				{
					id: "tracked-2",
					movieId: "123",
					watchedDate: new Date("2024-01-10"),
					movie: { title: "Movie 1", colors: null },
				},
			];

			mockPrismaService.trackedMovie.findMany.mockResolvedValue(
				mockTrackedMovies,
			);

			const result = await service.getUserMovies("did:plc:abc123");

			expect(mockPrismaService.trackedMovie.findMany).toHaveBeenCalledWith({
				where: { userDid: "did:plc:abc123" },
				include: { movie: true },
				orderBy: [
					{ watchedDate: { sort: "desc", nulls: "last" } },
					{ createdAt: "desc" },
				],
			});
			expect(result).toHaveLength(2);
			expect(result[0].movieId).toBe("123");
			expect(result[0].watchCount).toBe(2);
			expect(result[0].id).toBe("tracked-1");
			expect(result[0].movie.colors).toEqual(colors);
			expect(result[1].movieId).toBe("456");
			expect(result[1].watchCount).toBe(1);
			expect(mockPrismaService.trackedMovie.findMany).toHaveBeenCalledTimes(1);
		});

		it("should return empty array when user has no tracked movies", async () => {
			mockPrismaService.trackedMovie.findMany.mockResolvedValue([]);

			const result = await service.getUserMovies("did:plc:unknown");

			expect(result).toEqual([]);
		});
	});
	describe("date corrections", () => {
		it("scopes lookup to the owner and rejects missing/foreign Watches", async () => {
			mockPrismaService.trackedMovie.findFirst.mockResolvedValue(null);
			await expect(
				service.updateMovieWatchDate("owner", { did: "owner" }, "watch", null),
			).rejects.toThrow("Watch not found");
			expect(mockPrismaService.trackedMovie.findFirst).toHaveBeenCalledWith({
				where: { id: "watch", userDid: "owner" },
			});
			expect(mockGetRecord).not.toHaveBeenCalled();
		});
		it("indexes the corrected date under the same Watch without changing counts", async () => {
			mockPrismaService.trackedMovie.findFirst.mockResolvedValue({
				id: "watch",
				rkey: "original",
				cid: "previous",
			});
			mockGetRecord.mockResolvedValue({
				data: { value: { createdAt: "2020-01-01T00:00:00Z" } },
			});
			mockApplyWrites.mockResolvedValue({
				data: { results: [{ cid: "edited" }] },
			});
			await service.updateMovieWatchDate(
				"owner",
				{ did: "owner" },
				"watch",
				null,
			);
			expect(mockPrismaService.trackedMovie.updateMany).toHaveBeenCalledWith({
				where: { id: "watch", userDid: "owner", cid: "previous" },
				data: { cid: "edited", watchedDate: null },
			});
		});
	});
	it("import indexing leaves a concurrently corrected Watch untouched", async () => {
		mockFetch.mockResolvedValue({
			ok: true,
			json: async () => ({ id: 1, title: "Movie", name: "Show", seasons: [] }),
		});
		await service.indexTrackedMovie(
			"uri",
			"cid",
			"original-key",
			"owner",
			"1",
			undefined,
			true,
		);
		expect(mockPrismaService.trackedMovie.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { userDid_rkey: { userDid: "owner", rkey: "original-key" } },
				update: {},
			}),
		);
	});
});
