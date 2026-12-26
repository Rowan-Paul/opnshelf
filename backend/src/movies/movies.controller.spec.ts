import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { WatchWriteInterceptor } from "../privacy/watch-operation";
import { WatchReadGuard } from "../privacy/watch-access";
import type { Mocked } from "vitest";
import { Test, type TestingModule } from "@nestjs/testing";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import type { AuthenticatedRequest } from "../auth/types";

// Mock PrismaService before importing
vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

// Mock @atproto modules to prevent import errors
vi.mock("@atproto/oauth-client-node", () => ({}));
vi.mock("@atproto/api", () => ({}));

import { MoviesController } from "./movies.controller";
import { MoviesService } from "./movies.service";

describe("MoviesController", () => {
	let controller: MoviesController;
	let moviesService: Mocked<MoviesService>;

	const mockMoviesService = {
		getMovieDetails: vi.fn(),
		getMovieCredits: vi.fn(),
		getMovieCollection: vi.fn(),
		getMovieByTMDBId: vi.fn(),
		getMovieWatchHistory: vi.fn(),
		markWatched: vi.fn(),
		indexTrackedMovie: vi.fn(),
		unmarkWatched: vi.fn(),
		upsertMovie: vi.fn(),
	};

	const mockAuthService = {
		getUser: vi.fn(),
		revokeBySessionId: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();

		const module: TestingModule = await Test.createTestingModule({
			controllers: [MoviesController],
			providers: [
				{ provide: MoviesService, useValue: mockMoviesService },
				{ provide: AuthService, useValue: mockAuthService },
				AuthGuard,
			],
		})
			.overrideGuard(WatchReadGuard)
			.useValue({ canActivate: () => true })
			.overrideGuard(OptionalAuthGuard)
			.useValue({ canActivate: () => true })
			.overrideInterceptor(WatchWriteInterceptor)
			.useValue({
				intercept: (_context: unknown, next: { handle: () => unknown }) =>
					next.handle(),
			})
			.compile();

		controller = module.get<MoviesController>(MoviesController);
		moviesService = module.get(MoviesService);
	});

	describe("getMovieDetails", () => {
		it("returns TMDB details without reading or writing the catalogue", async () => {
			const mockMovie = {
				id: 123,
				title: "Test Movie",
				overview: "A test movie description",
				release_date: "2024-01-01",
				poster_path: "/poster.jpg",
				backdrop_path: "/backdrop.jpg",
				runtime: 120,
				vote_average: 7.5,
				trailer: {
					id: "trailer-1",
					key: "abc123",
					name: "Official Trailer",
					site: "YouTube",
					type: "Trailer",
					sourceMediaType: "movie",
				},
			};
			mockMoviesService.getMovieDetails.mockResolvedValue(mockMovie);
			mockMoviesService.getMovieCredits.mockResolvedValue(undefined);

			const result = await controller.getMovieDetails("123");

			expect(result).toEqual(mockMovie);
			expect(mockMoviesService.getMovieDetails).toHaveBeenCalledWith("123");
			expect(mockMoviesService.getMovieByTMDBId).not.toHaveBeenCalled();
			expect(mockMoviesService.upsertMovie).not.toHaveBeenCalled();
		});

		it("adds the collection the movie belongs to", async () => {
			const movie = { id: 2, title: "Second" };
			const collection = {
				id: 10,
				name: "Example Collection",
				movies: [
					{ id: 1, title: "First" },
					{ id: 2, title: "Second" },
				],
			};
			mockMoviesService.getMovieDetails.mockResolvedValue(movie);
			mockMoviesService.getMovieCredits.mockResolvedValue(undefined);
			mockMoviesService.getMovieCollection.mockResolvedValue(collection);

			await expect(controller.getMovieDetails("2")).resolves.toEqual({
				...movie,
				collection,
			});
			expect(mockMoviesService.getMovieCollection).toHaveBeenCalledWith(movie);
		});
	});

	const createMockRequest = (user: {
		did: string;
		session: { did: string };
	}): AuthenticatedRequest => {
		return { user } as unknown as AuthenticatedRequest;
	};

	it("omits the date for an undated movie Watch", async () => {
		const mockUser = {
			did: "did:plc:abc123",
			session: { did: "did:plc:abc123" },
		};
		mockMoviesService.getMovieWatchHistory.mockResolvedValue([
			{ id: "watch-1", rkey: "check-in-key", watchedDate: null },
		]);

		const result = await controller.getMovieWatchHistory(
			mockUser.did,
			"123",
			createMockRequest(mockUser),
		);

		expect(result).toEqual([
			{ id: "watch-1", rkey: "check-in-key", watchedDate: undefined },
		]);
	});

	describe("markWatched", () => {
		it.each([
			["a chosen date", "2024-01-10T08:30:00Z", "2024-01-10T08:30:00Z"],
			["no date given", undefined, "2024-01-15T10:00:00Z"],
			["an explicitly undated Watch", null, undefined],
		])("keeps the Watch date for %s", async (_case, watchedAt, recordedAt) => {
			const mockUser = {
				did: "did:plc:abc123",
				session: { did: "did:plc:abc123" },
			};
			mockMoviesService.markWatched.mockResolvedValue({
				uri: "at://uri",
				cid: "cid",
				rkey: "rkey",
				record: { watchedAt: recordedAt },
			});
			await controller.markWatched(
				{ movieId: "456", watchedAt },
				createMockRequest(mockUser),
			);
			expect(mockMoviesService.markWatched).toHaveBeenCalledWith(
				"did:plc:abc123",
				mockUser.session,
				"456",
				watchedAt,
			);
			expect(mockMoviesService.indexTrackedMovie).toHaveBeenCalledWith(
				"at://uri",
				"cid",
				"rkey",
				"did:plc:abc123",
				"456",
				recordedAt,
			);
		});

		it("should return minimal response when optimistic update fails", async () => {
			const mockUser = {
				did: "did:plc:abc123",
				session: { did: "did:plc:abc123" },
			};
			const mockMarkWatchedResult = {
				uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-789-1234567890",
				cid: "cid789",
				rkey: "movie-789-1234567890",
				record: {
					watchedAt: "2024-01-20T15:30:00Z",
				},
			};

			mockMoviesService.markWatched.mockResolvedValue(mockMarkWatchedResult);
			mockMoviesService.indexTrackedMovie.mockRejectedValue(
				new Error("DB error"),
			);

			const req = createMockRequest(mockUser);
			const result = await controller.markWatched({ movieId: "789" }, req);

			expect(result).toEqual({
				uri: "at://did:plc:abc123/xyz.opnshelf.movie/movie-789-1234567890",
				cid: "cid789",
				rkey: "movie-789-1234567890",
				movieId: "789",
				userDid: "did:plc:abc123",
			});
		});
	});

	describe("unmarkWatched", () => {
		it.each([
			["latest", "latest"],
			["all", "all"],
			[undefined, "latest"],
		] as const)("removes Watches in mode %s as %s", async (mode, expected) => {
			const mockUser = {
				did: "did:plc:abc123",
				session: { did: "did:plc:abc123" },
			};

			await controller.unmarkWatched("123", mode, createMockRequest(mockUser));
			expect(mockMoviesService.unmarkWatched).toHaveBeenCalledWith(
				"did:plc:abc123",
				mockUser.session,
				"123",
				expected,
			);
		});
	});
});
