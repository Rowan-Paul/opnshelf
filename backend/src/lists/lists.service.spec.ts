import { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import { watchOperation } from "../privacy/watch-operation";
import { privacyRepositoryConfig } from "../privacy/privacy-category";
// Repository routing is tested separately; these tests isolate public content behavior.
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
import { Test, type TestingModule } from "@nestjs/testing";
import { Logger } from "@nestjs/common";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

const mockGetRecord = vi.fn();
const mockApplyWrites = vi.fn();
const mockPutRecord = vi.fn();
const mockDeleteRecord = vi.fn();
const mockListRecords = vi.fn();
vi.mock("@atproto/api", () => ({
	Agent: class {
		com = {
			atproto: {
				repo: {
					getRecord: mockGetRecord,
					applyWrites: mockApplyWrites,
					putRecord: mockPutRecord,
					deleteRecord: mockDeleteRecord,
					listRecords: mockListRecords,
				},
			},
		};
	},
}));

vi.mock("@atproto/common", () => ({
	TID: {
		nextStr: vi.fn(() => "testtid123"),
	},
}));

vi.mock("../lexicons/xyz/opnshelf/list", () => ({
	main: {
		build: vi.fn((data: Record<string, unknown>) => ({
			$type: "xyz.opnshelf.list",
			...data,
		})),
		parse: vi.fn((data: Record<string, unknown>) => data),
	},
	$nsid: "xyz.opnshelf.list",
}));

vi.mock("../lexicons/xyz/opnshelf/list/item", () => ({
	main: {
		build: vi.fn((data: Record<string, unknown>) => ({
			$type: "xyz.opnshelf.list.item",
			...data,
		})),
	},
	$nsid: "xyz.opnshelf.list.item",
}));

import { MoviesService } from "../movies/movies.service";
import { PrismaService } from "../prisma/prisma.service";
import { ShowsService } from "../shows/shows.service";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import { ListsService } from "./lists.service";

describe("ListsService", () => {
	let service: ListsService;

	const mockPrismaService = {
		privacyScope: {
			updateMany: vi.fn(),
			findMany: vi.fn().mockResolvedValue([]),
			findUnique: vi.fn().mockResolvedValue(null),
		},
		list: {
			findUnique: vi.fn().mockResolvedValue({ rkey: "test-rkey" }),
			findMany: vi.fn(),
			findFirst: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			delete: vi.fn(),
			deleteMany: vi.fn(),
			upsert: vi.fn(),
		},
		listItem: {
			findFirst: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			delete: vi.fn(),
			deleteMany: vi.fn(),
			upsert: vi.fn(),
			count: vi.fn(),
		},
		trackedMovie: {
			findMany: vi.fn(),
		},
		trackedEpisode: {
			findMany: vi.fn(),
		},
		episode: {
			findMany: vi.fn(),
		},
		$executeRaw: vi.fn(),
		$transaction: vi.fn(),
	};

	const mockMoviesService = {
		getMovieDetails: vi.fn(),
		upsertMovie: vi.fn(),
		getMovieByTMDBId: vi.fn(),
	};

	const mockShowsService = {
		getShowDetails: vi.fn(),
		upsertShow: vi.fn(),
		getShowByTMDBId: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		mockGetRecord.mockReset();
		mockPutRecord.mockReset();
		mockDeleteRecord.mockReset();
		mockListRecords.mockReset();

		// Default: viewer has watched nothing and there are no episode names to
		// resolve. Individual tests override where needed.
		mockPrismaService.trackedMovie.findMany.mockResolvedValue([]);
		mockPrismaService.trackedEpisode.findMany.mockResolvedValue([]);
		mockPrismaService.episode.findMany.mockResolvedValue([]);
		mockPrismaService.$transaction.mockImplementation((run) =>
			run(mockPrismaService),
		);

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				ListsService,
				{
					provide: ContentPrivacyCoordinator,
					useValue: {
						prepareNewList: vi.fn(),
						activateNewList: vi.fn(),
						write: (
							did: string,
							_category: string,
							_rkey: string | undefined,
							work: () => Promise<unknown>,
						) =>
							watchOperation.run(
								{
									did,
									visibility: "public",
									signal: AbortSignal.timeout(10000),
									repository: privacyRepositoryConfig("lists", "new"),
								},
								work,
							),
					},
				},
				{ provide: PrismaService, useValue: mockPrismaService },
				{ provide: MoviesService, useValue: mockMoviesService },
				{ provide: ShowsService, useValue: mockShowsService },
			],
		}).compile();

		service = module.get<ListsService>(ListsService);
	});

	describe("provisionDefaultLists", () => {
		it("indexes repo-backed default lists before creating missing defaults", async () => {
			mockPrismaService.list.findMany
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([
					{
						id: "list-watchlist",
						rkey: "watchlist-rkey",
						uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist-rkey",
						cid: "cid-watchlist",
						userDid: "did:plc:abc123",
						name: "Watchlist",
						description: "Items you want to watch",
						slug: "watchlist",
						isDefault: true,
						createdAt: new Date("2024-01-01"),
						updatedAt: new Date("2024-01-01"),
					},
					{
						id: "list-favorites",
						rkey: "favorites-rkey",
						uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
						cid: "cid-favorites",
						userDid: "did:plc:abc123",
						name: "Favorites",
						description: "Your favorite items",
						slug: "favorites",
						isDefault: true,
						createdAt: new Date("2024-01-02"),
						updatedAt: new Date("2024-01-02"),
					},
				]);
			mockListRecords.mockResolvedValue({
				data: {
					records: [
						{
							uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
							cid: "cid-favorites",
							value: {
								name: "Favorites",
								description: "Your favorite items",
								slug: "favorites",
								isDefault: true,
								createdAt: "2024-01-02T00:00:00.000Z",
							},
						},
					],
				},
			});
			mockPrismaService.list.upsert.mockResolvedValue({
				id: "list-favorites",
				rkey: "favorites-rkey",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
				cid: "cid-favorites",
				userDid: "did:plc:abc123",
				name: "Favorites",
				description: "Your favorite items",
				slug: "favorites",
				isDefault: true,
				createdAt: new Date("2024-01-02"),
				updatedAt: new Date("2024-01-02"),
			});
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist-rkey",
					cid: "cid-watchlist",
				},
			});
			mockPrismaService.list.create.mockResolvedValue({
				id: "list-watchlist",
				rkey: "watchlist-rkey",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist-rkey",
				cid: "cid-watchlist",
				userDid: "did:plc:abc123",
				name: "Watchlist",
				description: "Items you want to watch",
				slug: "watchlist",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-01"),
			});

			const result = await service.provisionDefaultLists("did:plc:abc123", {
				did: "did:plc:abc123",
			});

			expect(mockListRecords).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.list",
				limit: 100,
				cursor: undefined,
			});
			expect(mockPrismaService.list.upsert).toHaveBeenCalledWith({
				where: {
					userDid_rkey: {
						userDid: "did:plc:abc123",
						rkey: "favorites-rkey",
					},
				},
				create: {
					rkey: "favorites-rkey",
					uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
					cid: "cid-favorites",
					userDid: "did:plc:abc123",
					name: "Favorites",
					description: "Your favorite items",
					slug: "favorites",
					isDefault: true,
				},
				update: {
					uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
					cid: "cid-favorites",
					name: "Favorites",
					description: "Your favorite items",
					slug: "favorites",
					isDefault: true,
				},
			});
			expect(mockPutRecord).toHaveBeenCalledTimes(1);
			expect(mockPutRecord).toHaveBeenCalledWith(
				expect.objectContaining({
					collection: "xyz.opnshelf.list",
					record: expect.objectContaining({
						slug: "watchlist",
					}),
				}),
			);
			expect(result.map((list) => list.slug)).toEqual([
				"watchlist",
				"favorites",
			]);
		});

		it("does not create duplicates when both default lists already exist locally", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "list-watchlist",
					rkey: "watchlist-rkey",
					uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist-rkey",
					cid: "cid-watchlist",
					userDid: "did:plc:abc123",
					name: "Watchlist",
					description: "Items you want to watch",
					slug: "watchlist",
					isDefault: true,
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-01"),
				},
				{
					id: "list-favorites",
					rkey: "favorites-rkey",
					uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites-rkey",
					cid: "cid-favorites",
					userDid: "did:plc:abc123",
					name: "Favorites",
					description: "Your favorite items",
					slug: "favorites",
					isDefault: true,
					createdAt: new Date("2024-01-02"),
					updatedAt: new Date("2024-01-02"),
				},
			]);

			const result = await service.provisionDefaultLists("did:plc:abc123", {
				did: "did:plc:abc123",
			});

			expect(mockListRecords).not.toHaveBeenCalled();
			expect(mockPutRecord).not.toHaveBeenCalled();
			expect(result.map((list) => list.slug)).toEqual([
				"watchlist",
				"favorites",
			]);
		});
	});

	describe("getUserLists", () => {
		it("should return lists with item counts", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "list-1",
					rkey: "watchlist-abc123",
					name: "Watchlist",
					description: "Movies to watch",
					slug: "watchlist-abc123",
					isDefault: true,
					_count: { items: 5 },
					items: [{ movie: { posterPath: "/poster.jpg" }, show: null }],
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-02"),
				},
			]);

			const result = await service.getUserLists("did:plc:abc123");

			expect(result[0].itemCount).toBe(5);
			expect(result[0].coverPosterPath).toBe("/poster.jpg");
			expect(mockPrismaService.list.findMany).toHaveBeenCalledWith({
				where: { userDid: "did:plc:abc123" },
				orderBy: [{ isDefault: "desc" }, { name: "asc" }],
				include: {
					_count: { select: { items: true } },
					items: {
						take: 1,
						orderBy: [{ position: "asc" }, { createdAt: "asc" }],
						select: {
							movie: { select: { posterPath: true } },
							show: { select: { posterPath: true } },
						},
					},
				},
			});
		});

		it("falls back to the show poster, and omits the cover when there is none", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "list-show",
					rkey: "shows",
					name: "Shows",
					slug: "shows",
					isDefault: false,
					_count: { items: 1 },
					items: [{ movie: null, show: { posterPath: "/show.jpg" } }],
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-02"),
				},
				{
					id: "list-empty",
					rkey: "empty",
					name: "Empty",
					slug: "empty",
					isDefault: false,
					_count: { items: 0 },
					items: [],
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-02"),
				},
			]);

			const result = await service.getUserLists("did:plc:abc123");

			expect(result[0].coverPosterPath).toBe("/show.jpg");
			expect(result[1].coverPosterPath).toBeUndefined();
		});

		it("excludes private and migrating Lists from public summaries", async () => {
			mockPrismaService.privacyScope.findMany.mockResolvedValue([
				{ listRkey: "hidden" },
			]);
			mockPrismaService.list.findMany.mockResolvedValue([]);
			await service.getPublicUserLists("owner");
			expect(mockPrismaService.list.findMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: { userDid: "owner", rkey: { notIn: ["hidden"] } },
				}),
			);
			mockPrismaService.list.findMany.mockClear();
			await service.getUserLists("owner");
			expect(mockPrismaService.list.findMany).toHaveBeenCalledWith(
				expect.objectContaining({ where: { userDid: "owner" } }),
			);
		});

		it("should expose public list summaries via the same ordering", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "list-1",
					rkey: "favorites",
					name: "Favorites",
					description: "Best of the best",
					slug: "favorites",
					isDefault: true,
					_count: { items: 2 },
					items: [],
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-02"),
				},
			]);

			await expect(
				service.getPublicUserLists("did:plc:public123"),
			).resolves.toMatchObject([
				{
					slug: "favorites",
					itemCount: 2,
				},
			]);
		});

		it.each([null, "other"])(
			"hides private List details from %s but preserves the owner path",
			async (viewer) => {
				mockPrismaService.privacyScope.findUnique.mockResolvedValueOnce({
					visibility: "private",
					targetVisibility: null,
				});
				await expect(
					service.getPublicList("owner", "favorites", viewer),
				).resolves.toBeNull();
				const getList = vi
					.spyOn(service, "getList")
					.mockResolvedValueOnce(null);
				await service.getPublicList("owner", "favorites", "owner");
				expect(getList).toHaveBeenCalledWith(
					"owner",
					"favorites",
					"owner",
					undefined,
					undefined,
					undefined,
				);
				getList.mockRestore();
			},
		);

		it("should expose public list details for a user's slug", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "favorites",
				uri: "at://did:plc:public123/xyz.opnshelf.list/favorites",
				userDid: "did:plc:public123",
				name: "Favorites",
				description: "Best of the best",
				slug: "favorites",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 0 },
			});

			await expect(
				service.getPublicList("did:plc:public123", "favorites", null),
			).resolves.toMatchObject({
				slug: "favorites",
				userDid: "did:plc:public123",
			});
			expect(mockPrismaService.list.findFirst).toHaveBeenCalledWith({
				where: { userDid: "did:plc:public123", slug: "favorites" },
				include: {
					_count: {
						select: { items: true },
					},
				},
			});
		});
	});

	describe("getListsForItem", () => {
		it("should return list membership for a movie", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "list-1",
					name: "Watchlist",
					slug: "watchlist",
					isDefault: true,
					items: [{ id: "item-1" }],
				},
				{
					id: "list-2",
					name: "Favorites",
					slug: "favorites",
					isDefault: true,
					items: [],
				},
			]);

			const result = await service.getListsForItem(
				"did:plc:abc123",
				"movie",
				"123",
			);

			expect(result).toHaveLength(2);
			expect(result[0].isInList).toBe(true);
			expect(result[1].isInList).toBe(false);
		});
	});

	describe("getListMemberships", () => {
		it("groups every list item under one entry per media item", async () => {
			mockPrismaService.list.findMany.mockResolvedValue([
				{
					id: "watchlist",
					items: [
						{
							mediaType: "movie",
							mediaId: "550",
							seasonNumber: 0,
							episodeNumber: 0,
						},
						{
							mediaType: "episode",
							mediaId: "1399",
							seasonNumber: 1,
							episodeNumber: 2,
						},
					],
				},
				{
					id: "favorites",
					items: [
						{
							mediaType: "movie",
							mediaId: "550",
							seasonNumber: 0,
							episodeNumber: 0,
						},
					],
				},
			]);

			const result = await service.getListMemberships("did:plc:abc123");

			expect(mockPrismaService.list.findMany).toHaveBeenCalledWith(
				expect.objectContaining({ where: { userDid: "did:plc:abc123" } }),
			);
			expect(result).toEqual([
				{
					mediaType: "movie",
					mediaId: "550",
					seasonNumber: 0,
					episodeNumber: 0,
					listIds: ["watchlist", "favorites"],
				},
				{
					mediaType: "episode",
					mediaId: "1399",
					seasonNumber: 1,
					episodeNumber: 2,
					listIds: ["watchlist"],
				},
			]);
		});
	});

	describe("getList", () => {
		it("should return all items when pagination is not requested", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "favorites",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites",
				userDid: "did:plc:abc123",
				name: "Favorites",
				description: "Best of the best",
				slug: "favorites",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 2 },
			});
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{
					id: "item-1",
					rkey: "item-1",
					mediaType: "movie",
					mediaId: "123",
					notes: null,
					position: 0,
					createdAt: new Date("2024-01-03"),
					movie: {
						movieId: "123",
						title: "Movie One",
						posterPath: "/one.jpg",
						backdropPath: null,
						releaseYear: 2024,
						releaseDate: new Date("2024-01-01"),
						overview: null,
						colors: null,
					},
					show: null,
				},
				{
					id: "item-2",
					rkey: "item-2",
					mediaType: "movie",
					mediaId: "456",
					notes: null,
					position: 1,
					createdAt: new Date("2024-01-02"),
					movie: {
						movieId: "456",
						title: "Movie Two",
						posterPath: "/two.jpg",
						backdropPath: null,
						releaseYear: 2023,
						releaseDate: new Date("2023-01-01"),
						overview: null,
						colors: null,
					},
					show: null,
				},
			]);

			const result = await service.getList("did:plc:abc123", "favorites", null);

			expect(result).toMatchObject({
				slug: "favorites",
				total: 2,
				watchedCount: 0,
				page: 1,
				pageSize: 2,
				totalPages: 1,
				hasPreviousPage: false,
				hasNextPage: false,
			});
			expect(result?.items).toHaveLength(2);
			expect(result?.items[0].watched).toBe(false);
			// Default sort is now `position` (insertion/manual order) with a
			// deterministic createdAt tiebreak.
			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledWith({
				where: { listId: "list-1" },
				orderBy: [{ position: "asc" }, { createdAt: "asc" }],
				include: {
					movie: true,
					show: true,
				},
			});
		});

		it("should clamp paginated requests to the last available page", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "watchlist",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist",
				userDid: "did:plc:abc123",
				name: "Watchlist",
				description: "Things to watch",
				slug: "watchlist",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 5 },
			});
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{
					id: "item-5",
					rkey: "item-5",
					mediaType: "movie",
					mediaId: "999",
					notes: null,
					position: 4,
					createdAt: new Date("2024-01-01"),
					movie: {
						movieId: "999",
						title: "Last Movie",
						posterPath: "/last.jpg",
						backdropPath: null,
						releaseYear: 2022,
						releaseDate: new Date("2022-01-01"),
						overview: null,
						colors: null,
					},
					show: null,
				},
			]);

			const result = await service.getList(
				"did:plc:abc123",
				"watchlist",
				null,
				9,
				2,
			);

			expect(result).toMatchObject({
				total: 5,
				page: 3,
				pageSize: 2,
				totalPages: 3,
				hasPreviousPage: true,
				hasNextPage: false,
			});
			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledWith({
				where: { listId: "list-1" },
				orderBy: [{ position: "asc" }, { createdAt: "asc" }],
				include: {
					movie: true,
					show: true,
				},
				skip: 4,
				take: 2,
			});
		});

		it.each([
			{ total: 0, page: undefined, pageSize: undefined, expectedSize: 0 },
			{ total: 0, page: 9, pageSize: 2, expectedSize: 2 },
			{ total: 5, page: 0, pageSize: 0, expectedSize: 1 },
			{ total: 5, page: undefined, pageSize: 100, expectedSize: 50 },
		])(
			"preserves pagination for total=$total, page=$page, pageSize=$pageSize",
			async ({ total, page, pageSize, expectedSize }) => {
				mockPrismaService.list.findFirst.mockResolvedValue({
					id: "list-1",
					rkey: "favorites",
					userDid: "did:plc:abc123",
					name: "Favorites",
					slug: "favorites",
					createdAt: new Date("2024-01-01"),
					updatedAt: new Date("2024-01-02"),
					_count: { items: total },
				});
				mockPrismaService.listItem.findMany.mockResolvedValue([]);

				const result = await service.getList(
					"did:plc:abc123",
					"favorites",
					null,
					page,
					pageSize,
				);

				expect(result).toMatchObject({
					total,
					page: 1,
					pageSize: expectedSize,
					totalPages: total === 0 ? 0 : Math.ceil(total / expectedSize),
					hasPreviousPage: false,
					hasNextPage: total > expectedSize,
				});
				if (total === 0) {
					expect(result?.items).toEqual([]);
					expect(mockPrismaService.listItem.findMany).not.toHaveBeenCalled();
				} else {
					expect(mockPrismaService.listItem.findMany).toHaveBeenCalledWith(
						expect.objectContaining({ skip: 0, take: expectedSize }),
					);
				}
			},
		);

		it("uses createdAt desc for the `added` sort", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "favorites",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/favorites",
				userDid: "did:plc:abc123",
				name: "Favorites",
				description: null,
				slug: "favorites",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 1 },
			});
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{
					id: "item-1",
					rkey: "item-1",
					mediaType: "movie",
					mediaId: "123",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 0,
					createdAt: new Date("2024-01-03"),
					movie: {
						movieId: "123",
						title: "Movie",
						posterPath: null,
						backdropPath: null,
						releaseYear: 2024,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
			]);

			await service.getList(
				"did:plc:abc123",
				"favorites",
				null,
				1,
				20,
				"added",
			);

			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledWith({
				where: { listId: "list-1" },
				orderBy: [{ createdAt: "desc" }],
				include: { movie: true, show: true },
				skip: 0,
				take: 20,
			});
		});

		it("sorts by title in memory across mixed movie/show items", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "mixed",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/mixed",
				userDid: "did:plc:abc123",
				name: "Mixed",
				description: null,
				slug: "mixed",
				isDefault: false,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 3 },
			});
			// Returned in arbitrary DB order; the service must sort A-Z by title.
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{
					id: "item-b",
					rkey: "item-b",
					mediaType: "show",
					mediaId: "20",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 2,
					createdAt: new Date("2024-01-03"),
					movie: null,
					show: {
						showId: "20",
						title: "Better Call Saul",
						posterPath: null,
						backdropPath: null,
						firstAirYear: 2015,
						firstAirDate: null,
						overview: null,
						colors: null,
					},
				},
				{
					id: "item-a",
					rkey: "item-a",
					mediaType: "movie",
					mediaId: "10",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 0,
					createdAt: new Date("2024-01-01"),
					movie: {
						movieId: "10",
						title: "Ámelie",
						posterPath: null,
						backdropPath: null,
						releaseYear: 2001,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
				{
					id: "item-c",
					rkey: "item-c",
					mediaType: "movie",
					mediaId: "30",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 1,
					createdAt: new Date("2024-01-02"),
					movie: {
						movieId: "30",
						title: "Casablanca",
						posterPath: null,
						backdropPath: null,
						releaseYear: 1942,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
			]);

			const result = await service.getList(
				"did:plc:abc123",
				"mixed",
				null,
				undefined,
				undefined,
				"title",
			);

			expect(result?.items.map((i) => i.media.title)).toEqual([
				"Ámelie",
				"Better Call Saul",
				"Casablanca",
			]);
			// title/year sort fetches the whole list (no orderBy/skip/take).
			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledWith({
				where: { listId: "list-1" },
				include: { movie: true, show: true },
			});
		});

		it("sorts by year ascending with nulls last", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "mixed",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/mixed",
				userDid: "did:plc:abc123",
				name: "Mixed",
				description: null,
				slug: "mixed",
				isDefault: false,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 3 },
			});
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{
					id: "item-noyear",
					rkey: "item-noyear",
					mediaType: "movie",
					mediaId: "10",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 0,
					createdAt: new Date("2024-01-01"),
					movie: {
						movieId: "10",
						title: "Undated",
						posterPath: null,
						backdropPath: null,
						releaseYear: null,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
				{
					id: "item-2015",
					rkey: "item-2015",
					mediaType: "show",
					mediaId: "20",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 1,
					createdAt: new Date("2024-01-02"),
					movie: null,
					show: {
						showId: "20",
						title: "Newer Show",
						posterPath: null,
						backdropPath: null,
						firstAirYear: 2015,
						firstAirDate: null,
						overview: null,
						colors: null,
					},
				},
				{
					id: "item-1990",
					rkey: "item-1990",
					mediaType: "movie",
					mediaId: "30",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 2,
					createdAt: new Date("2024-01-03"),
					movie: {
						movieId: "30",
						title: "Older Movie",
						posterPath: null,
						backdropPath: null,
						releaseYear: 1990,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
			]);

			const result = await service.getList(
				"did:plc:abc123",
				"mixed",
				null,
				undefined,
				undefined,
				"year",
			);

			expect(result?.items.map((i) => i.media.releaseYear)).toEqual([
				1990,
				2015,
				undefined,
			]);
		});

		it("marks items watched relative to the viewer and counts them list-wide", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "watchlist",
				uri: "at://did:plc:abc123/xyz.opnshelf.list/watchlist",
				userDid: "did:plc:abc123",
				name: "Watchlist",
				description: null,
				slug: "watchlist",
				isDefault: true,
				createdAt: new Date("2024-01-01"),
				updatedAt: new Date("2024-01-02"),
				_count: { items: 2 },
			});
			const rows = [
				{
					id: "item-movie",
					rkey: "item-movie",
					mediaType: "movie",
					mediaId: "123",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 0,
					createdAt: new Date("2024-01-01"),
					movie: {
						movieId: "123",
						title: "Watched Movie",
						posterPath: null,
						backdropPath: null,
						releaseYear: 2024,
						releaseDate: null,
						overview: null,
						colors: null,
					},
					show: null,
				},
				{
					id: "item-show",
					rkey: "item-show",
					mediaType: "show",
					mediaId: "456",
					seasonNumber: 0,
					episodeNumber: 0,
					notes: null,
					position: 1,
					createdAt: new Date("2024-01-02"),
					movie: null,
					show: {
						showId: "456",
						title: "Unwatched Show",
						posterPath: null,
						backdropPath: null,
						firstAirYear: 2020,
						firstAirDate: null,
						overview: null,
						colors: null,
					},
				},
			];
			mockPrismaService.listItem.findMany.mockResolvedValue(rows);
			mockPrismaService.trackedMovie.findMany.mockResolvedValue([
				{ movieId: "123" },
				{ movieId: "123" },
			]);
			// Three episode Watches of the show entry: enough to make it watched,
			// but never a Watch count for the show itself.
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ showId: "456", seasonNumber: 1, episodeNumber: 1 },
				{ showId: "456", seasonNumber: 1, episodeNumber: 1 },
				{ showId: "456", seasonNumber: 1, episodeNumber: 2 },
			]);

			const result = await service.getList(
				"did:plc:abc123",
				"watchlist",
				"did:plc:abc123",
			);

			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledTimes(1);
			expect(result?.watchedCount).toBe(2);
			const byId = new Map(result?.items.map((i) => [i.id, i]));
			expect(byId.get("item-movie")).toMatchObject({
				watched: true,
				watchCount: 2,
			});
			// Watched for the filter, but no count: 3 would be episode Watches,
			// which is a different quantity from "watched 3 times".
			expect(byId.get("item-show")).toMatchObject({
				watched: true,
				watchCount: 0,
			});
			const sorted = await service.getList(
				"did:plc:abc123",
				"watchlist",
				"did:plc:abc123",
				1,
				1,
				"title",
			);
			expect(sorted?.items).toHaveLength(1);
			expect(sorted?.watchedCount).toBe(2);
			expect(mockPrismaService.listItem.findMany).toHaveBeenCalledTimes(2);
			expect(mockPrismaService.trackedMovie.findMany).toHaveBeenCalledWith({
				where: {
					userDid: "did:plc:abc123",
					status: "watched",
					movieId: { in: ["123"] },
				},
				select: { movieId: true },
			});
		});
	});

	describe("reorderListItems", () => {
		it("reassigns positions 0..n-1 in a transaction", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{ id: "a" },
				{ id: "b" },
				{ id: "c" },
			]);
			mockPrismaService.$executeRaw.mockResolvedValue(3);

			await service.reorderListItems("did:plc:abc123", "watchlist", [
				"c",
				"a",
				"b",
			]);

			expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
			expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
			expect(mockPrismaService.$executeRaw).toHaveBeenCalledWith(
				expect.anything(),
				JSON.stringify(["c", "a", "b"]),
				"list-1",
			);
		});

		it("rolls back if an item disappeared before positions were written", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{ id: "a" },
				{ id: "b" },
			]);
			mockPrismaService.$executeRaw.mockResolvedValue(1);
			await expect(
				service.reorderListItems("did:plc:abc123", "watchlist", ["b", "a"]),
			).rejects.toThrow("List changed");
		});

		it("throws NotFound when the list does not exist", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue(null);

			await expect(
				service.reorderListItems("did:plc:abc123", "missing", ["a"]),
			).rejects.toThrow("List not found");
		});

		it("rejects when ids do not cover every list item", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{ id: "a" },
				{ id: "b" },
			]);

			await expect(
				service.reorderListItems("did:plc:abc123", "watchlist", ["a"]),
			).rejects.toThrow("every item");
			expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
		});

		it("rejects ids that do not belong to the list", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{ id: "a" },
				{ id: "b" },
			]);

			await expect(
				service.reorderListItems("did:plc:abc123", "watchlist", ["a", "z"]),
			).rejects.toThrow("does not belong");
			expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
		});

		it("rejects duplicate ids", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findMany.mockResolvedValue([
				{ id: "a" },
				{ id: "b" },
			]);

			await expect(
				service.reorderListItems("did:plc:abc123", "watchlist", ["a", "a"]),
			).rejects.toThrow("Duplicate");
			expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
		});
	});

	it.each([
		["  New note  ", "New note"],
		["  ", null],
	])("updates only the List item note for %j", async (input, notes) => {
		const userDid = "did:plc:abc123";
		const record = {
			$type: "xyz.opnshelf.list.item",
			listRkey: "watchlist-key",
			mediaType: "episode",
			mediaId: "123",
			seasonNumber: 1,
			episodeNumber: 2,
			createdAt: "2024-01-01T00:00:00Z",
		};
		mockPrismaService.listItem.findFirst.mockResolvedValue({
			id: "item-1",
			rkey: "item-key",
		});
		mockGetRecord.mockResolvedValue({
			data: { value: { ...record, notes: "Old note" } },
		});
		mockApplyWrites.mockResolvedValue({
			data: { results: [{ cid: "updated-cid" }] },
		});

		await service.updateListItemNote(
			userDid,
			{ did: userDid },
			"watchlist",
			"item-1",
			input,
		);

		expect(mockPrismaService.listItem.findFirst).toHaveBeenCalledWith({
			where: { id: "item-1", list: { userDid, slug: "watchlist" } },
		});
		expect(mockApplyWrites).toHaveBeenCalledWith({
			repo: userDid,
			validate: false,
			writes: [
				{
					$type: "com.atproto.repo.applyWrites#update",
					collection: "xyz.opnshelf.list.item",
					rkey: "item-key",
					value: notes === null ? record : { ...record, notes },
				},
			],
		});
		expect(mockPrismaService.listItem.update).toHaveBeenCalledWith({
			where: { id: "item-1" },
			data: { notes, cid: "updated-cid" },
		});
	});

	describe("addToList", () => {
		it("reports PDS write throttling without retrying or projecting a List item", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "watchlist-abc123",
			});
			mockPrismaService.listItem.findUnique.mockResolvedValue(null);
			mockShowsService.getShowDetails.mockResolvedValue({ id: 456 });
			mockShowsService.upsertShow.mockResolvedValue({ showId: "456" });
			mockPutRecord.mockRejectedValueOnce(
				Object.assign(new Error("upstream private details"), { status: 429 }),
			);

			await expect(
				service.addToList(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"watchlist",
					{ mediaType: "show", mediaId: "456" },
				),
			).rejects.toMatchObject({
				status: 429,
				message: "Too many writes to your repository. Try again later.",
			});
			expect(mockPutRecord).toHaveBeenCalledTimes(1);
			expect(mockGetRecord).not.toHaveBeenCalled();
			expect(mockPrismaService.listItem.create).not.toHaveBeenCalled();
		});

		describe("when the write response is lost", () => {
			const did = "did:plc:abc123";
			const collection = "xyz.opnshelf.list.item";
			const rkey = "originalkey";
			const uri = `at://${did}/${collection}/${rkey}`;
			const identity = { recordKey: rkey, createdAt: new Date("2026-12-10") };
			const dto = {
				mediaType: "show",
				mediaId: "456",
				notes: "Later",
			} as const;
			const disconnect = new Error("UND_ERR_SOCKET error");
			const indexed = {
				id: "item-1",
				rkey,
				uri,
				mediaType: "show",
				mediaId: "456",
				createdAt: identity.createdAt,
				movie: null,
				show: null,
			};
			const attempt = () =>
				service.addToList(did, { did }, "watchlist", dto, identity);

			beforeEach(() => {
				mockPrismaService.list.findFirst.mockResolvedValue({
					id: "list-1",
					rkey: "watchlist-abc123",
				});
				mockPrismaService.listItem.findUnique
					.mockReset()
					.mockResolvedValue(null);
				mockPrismaService.listItem.create.mockReset();
				mockPrismaService.listItem.count.mockResolvedValue(0);
				mockShowsService.getShowDetails.mockResolvedValue({ id: 456 });
				mockPutRecord.mockRejectedValueOnce(disconnect);
				mockGetRecord.mockImplementation(async () => ({
					data: {
						uri,
						cid: "confirmed-cid",
						value: mockPutRecord.mock.calls[0][0].record,
					},
				}));
			});

			it("confirms the saved item by its original key without a second write", async () => {
				mockPrismaService.listItem.create.mockResolvedValueOnce(indexed);
				await expect(attempt()).resolves.toMatchObject({ mediaId: "456" });
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
				expect(mockGetRecord).toHaveBeenCalledExactlyOnceWith({
					repo: did,
					collection,
					rkey,
				});
				expect(mockPrismaService.listItem.create).toHaveBeenCalledWith(
					expect.objectContaining({
						data: expect.objectContaining({ rkey, uri, cid: "confirmed-cid" }),
					}),
				);
			});

			it("keeps a confirmed private Space URI in the local projection", async () => {
				const privateUri = `at://${did}/space/xyz.opnshelf.lists/watchlist-abc123/${did}/${collection}/${rkey}`;
				mockGetRecord.mockImplementationOnce(async () => ({
					data: {
						uri: privateUri,
						cid: "private-cid",
						value: mockPutRecord.mock.calls[0][0].record,
					},
				}));
				mockPrismaService.listItem.create.mockResolvedValueOnce(indexed);
				await expect(
					watchOperation.run(
						{
							did,
							visibility: "private",
							repository: privacyRepositoryConfig("lists", "watchlist-abc123"),
							signal: new AbortController().signal,
						},
						attempt,
					),
				).resolves.toMatchObject({ mediaId: "456" });
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
				expect(mockGetRecord).toHaveBeenCalledExactlyOnceWith({
					repo: did,
					collection,
					rkey,
				});
				expect(mockPrismaService.listItem.create).toHaveBeenCalledWith(
					expect.objectContaining({
						data: expect.objectContaining({ uri: privateUri }),
					}),
				);
			});

			it("preserves the matching row if the stream indexed it first", async () => {
				mockPrismaService.listItem.findUnique
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce({
						...indexed,
						notes: "Edited note",
					});
				mockPrismaService.listItem.create.mockRejectedValueOnce({
					code: "P2002",
				});
				await expect(attempt()).resolves.toMatchObject({
					notes: "Edited note",
				});
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
				expect(mockPrismaService.listItem.update).not.toHaveBeenCalled();
			});

			it("does not mistake another indexed key for the original record", async () => {
				mockPrismaService.listItem.findUnique
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce({
						...indexed,
						rkey: "otherkey",
					});
				mockPrismaService.listItem.create.mockRejectedValueOnce({
					code: "P2002",
				});
				await expect(attempt()).rejects.toMatchObject({ code: "P2002" });
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
			});

			it.each([404, 403, 503])(
				"keeps the original error if confirmation returns %s",
				async (status) => {
					mockGetRecord.mockRejectedValueOnce({ status });
					await expect(attempt()).rejects.toBe(disconnect);
					expect(mockPutRecord).toHaveBeenCalledTimes(1);
					expect(mockPrismaService.listItem.create).not.toHaveBeenCalled();
				},
			);

			it("does not project a mismatched repository record", async () => {
				mockGetRecord.mockImplementationOnce(async () => ({
					data: {
						uri,
						cid: "confirmed-cid",
						value: { ...mockPutRecord.mock.calls[0][0].record, mediaId: "789" },
					},
				}));
				await expect(attempt()).rejects.toBe(disconnect);
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
				expect(mockPrismaService.listItem.create).not.toHaveBeenCalled();
			});
		});

		it("should add a movie to a list", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "watchlist-abc123",
			});
			mockPrismaService.listItem.findUnique.mockResolvedValue(null);
			mockMoviesService.getMovieDetails.mockResolvedValue({ id: 123 });
			mockMoviesService.upsertMovie.mockResolvedValue({ movieId: "123" });
			mockPrismaService.listItem.count.mockResolvedValue(0);
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.list.item/testtid123",
					cid: "cid123",
				},
			});
			mockPrismaService.listItem.create.mockResolvedValue({
				id: "item-1",
				rkey: "testtid123",
				mediaType: "movie",
				mediaId: "123",
				notes: "Want to watch",
				position: 0,
				createdAt: new Date("2024-01-01"),
				movie: {
					movieId: "123",
					title: "Test Movie",
					posterPath: "/poster.jpg",
					backdropPath: null,
					releaseYear: 2024,
					releaseDate: new Date("2024-01-01"),
					overview: null,
					colors: null,
				},
				show: null,
			});

			const result = await service.addToList(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"watchlist",
				{ mediaType: "movie", mediaId: "123", notes: "Want to watch" },
			);

			expect(result.mediaType).toBe("movie");
			expect(result.mediaId).toBe("123");
			expect(mockMoviesService.getMovieDetails).toHaveBeenCalledWith("123");
			expect(mockPrismaService.listItem.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						mediaType: "movie",
						mediaId: "123",
						movieId: "123",
						showId: null,
					}),
				}),
			);
		});

		it("should add a show to a list", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "favorites-abc123",
			});
			mockPrismaService.listItem.findUnique.mockResolvedValue(null);
			mockShowsService.getShowDetails.mockResolvedValue({ id: 456 });
			mockShowsService.upsertShow.mockResolvedValue({ showId: "456" });
			mockPrismaService.listItem.count.mockResolvedValue(1);
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.list.item/testtid123",
					cid: "cid123",
				},
			});
			mockPrismaService.listItem.create.mockResolvedValue({
				id: "item-2",
				rkey: "testtid123",
				mediaType: "show",
				mediaId: "456",
				notes: null,
				position: 1,
				createdAt: new Date("2024-01-01"),
				movie: null,
				show: {
					showId: "456",
					title: "Test Show",
					posterPath: "/poster.jpg",
					backdropPath: null,
					firstAirYear: 2024,
					firstAirDate: new Date("2024-01-01"),
					overview: null,
					colors: null,
				},
			});

			const result = await service.addToList(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"favorites",
				{ mediaType: "show", mediaId: "456" },
			);

			expect(result.mediaType).toBe("show");
			expect(result.mediaId).toBe("456");
			expect(mockShowsService.getShowDetails).toHaveBeenCalledWith("456");
			expect(mockPrismaService.listItem.create).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						mediaType: "show",
						mediaId: "456",
						movieId: null,
						showId: "456",
					}),
				}),
			);
		});
	});

	describe("removeFromList", () => {
		it("should remove a media item from a list", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({
				id: "list-1",
				rkey: "watchlist-abc123",
			});
			mockPrismaService.listItem.findUnique.mockResolvedValue({
				id: "item-1",
				rkey: "item-abc",
				mediaType: "movie",
				mediaId: "123",
			});

			await service.removeFromList(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"watchlist",
				"movie",
				"123",
			);

			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.list.item",
				rkey: "item-abc",
			});
			expect(mockPrismaService.listItem.deleteMany).toHaveBeenCalledWith({
				where: { id: "item-1" },
			});
		});

		it("succeeds when ingestion deletes the indexed item first", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockPrismaService.listItem.findUnique.mockResolvedValue({
				id: "item-1",
				rkey: "item-abc",
			});
			mockDeleteRecord.mockImplementation(async () => {
				await service.deleteListItemRecord("did:plc:abc123", "item-abc");
			});
			mockPrismaService.listItem.delete.mockRejectedValue(
				Object.assign(new Error("Record to delete does not exist"), {
					code: "P2025",
				}),
			);

			await expect(
				service.removeFromList(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"watchlist",
					"movie",
					"123",
				),
			).resolves.toBeUndefined();
			expect(mockPrismaService.listItem.deleteMany).toHaveBeenCalledWith({
				where: { id: "item-1" },
			});
		});
	});

	describe("removeUnconfirmedRecord", () => {
		const session = { did: "did:plc:abc123" };
		const membership = {
			listRkey: "watchlist-abc123",
			mediaType: "movie",
			mediaId: "123",
		} as const;
		const key = "3kjlgnsp4dx2w";
		const remove = () =>
			watchOperation.run(
				{
					did: session.did,
					visibility: "public",
					signal: new AbortController().signal,
				},
				() => service.removeUnconfirmedRecord(session, membership, key),
			);

		it("uses an atomic delete precondition for an exact matching record", async () => {
			mockGetRecord.mockResolvedValueOnce({
				data: {
					value: { $type: "xyz.opnshelf.list.item", ...membership },
					cid: "confirmed-cid",
				},
			});
			await remove();
			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: session.did,
				collection: "xyz.opnshelf.list.item",
				rkey: key,
				swapRecord: "confirmed-cid",
			});
		});

		it("does not delete an unrelated record at the remembered key", async () => {
			mockGetRecord.mockResolvedValueOnce({
				data: {
					value: {
						$type: "xyz.opnshelf.list.item",
						...membership,
						listRkey: "other-list",
					},
					cid: "other-cid",
				},
			});
			await expect(remove()).rejects.toThrow("no longer matches");
			expect(mockDeleteRecord).not.toHaveBeenCalled();
		});

		it("accepts absence but not an ambiguous repository error", async () => {
			mockGetRecord
				.mockRejectedValueOnce({ error: "RecordNotFound" })
				.mockRejectedValueOnce(new Error("PDS unavailable"));
			await expect(remove()).resolves.toBeUndefined();
			await expect(remove()).rejects.toThrow("PDS unavailable");
			expect(mockDeleteRecord).not.toHaveBeenCalled();
		});
	});

	describe("indexListItemRecord", () => {
		it("should index a movie list item record", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockMoviesService.getMovieByTMDBId.mockResolvedValue({ movieId: "123" });

			await service.indexListItemRecord(
				"at://did:plc:abc123/xyz.opnshelf.list.item/testtid123",
				"cid123",
				"testtid123",
				"did:plc:abc123",
				{
					$type: "xyz.opnshelf.list.item",
					listRkey: "watchlist-abc123",
					mediaType: "movie",
					mediaId: "123",
					notes: "Want to watch",
					createdAt: "2024-01-01T00:00:00.000Z",
				},
			);

			expect(mockPrismaService.listItem.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						userDid_rkey: {
							userDid: "did:plc:abc123",
							rkey: "testtid123",
						},
					},
					create: expect.objectContaining({
						userDid: "did:plc:abc123",
						mediaType: "movie",
						mediaId: "123",
						movieId: "123",
						showId: null,
					}),
				}),
			);
		});

		it("should index a show list item record", async () => {
			mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
			mockShowsService.getShowByTMDBId.mockResolvedValue({ showId: "456" });

			await service.indexListItemRecord(
				"at://did:plc:abc123/xyz.opnshelf.list.item/testtid123",
				"cid123",
				"testtid123",
				"did:plc:abc123",
				{
					$type: "xyz.opnshelf.list.item",
					listRkey: "favorites-abc123",
					mediaType: "show",
					mediaId: "456",
					createdAt: "2024-01-01T00:00:00.000Z",
				},
			);

			expect(mockPrismaService.listItem.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					create: expect.objectContaining({
						mediaType: "show",
						mediaId: "456",
						movieId: null,
						showId: "456",
					}),
				}),
			);
		});

		it.each(["movie", "show"] as const)(
			"rethrows transient TMDB failures while indexing a %s",
			async (mediaType) => {
				const isMovie = mediaType === "movie";
				const details = isMovie
					? mockMoviesService.getMovieDetails
					: mockShowsService.getShowDetails;
				const upsert = isMovie
					? mockMoviesService.upsertMovie
					: mockShowsService.upsertShow;
				const existing = isMovie
					? mockMoviesService.getMovieByTMDBId
					: mockShowsService.getShowByTMDBId;
				const outage = new TmdbServiceError("TMDB unavailable");
				mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
				existing.mockResolvedValue(null);
				details.mockRejectedValue(outage);

				await expect(
					service.indexListItemRecord(
						"at://did:plc:abc123/xyz.opnshelf.list.item/item-1",
						"cid-1",
						"item-1",
						"did:plc:abc123",
						{
							$type: "xyz.opnshelf.list.item",
							listRkey: "watchlist",
							mediaType,
							mediaId: "123",
							createdAt: "2024-01-01T00:00:00.000Z",
						},
					),
				).rejects.toBe(outage);

				expect(upsert).not.toHaveBeenCalled();
				expect(mockPrismaService.listItem.upsert).not.toHaveBeenCalled();
			},
		);

		it.each(["movie", "show"] as const)(
			"drops a permanently missing TMDB %s while indexing",
			async (mediaType) => {
				const isMovie = mediaType === "movie";
				const details = isMovie
					? mockMoviesService.getMovieDetails
					: mockShowsService.getShowDetails;
				const upsert = isMovie
					? mockMoviesService.upsertMovie
					: mockShowsService.upsertShow;
				const existing = isMovie
					? mockMoviesService.getMovieByTMDBId
					: mockShowsService.getShowByTMDBId;
				const errorSpy = vi.spyOn(Logger.prototype, "error");
				mockPrismaService.list.findFirst.mockResolvedValue({ id: "list-1" });
				existing.mockResolvedValue(null);
				details.mockRejectedValue(new TmdbNotFoundError("Not found", 404));

				await expect(
					service.indexListItemRecord(
						"at://did:plc:abc123/xyz.opnshelf.list.item/item-1",
						"cid-1",
						"item-1",
						"did:plc:abc123",
						{
							$type: "xyz.opnshelf.list.item",
							listRkey: "watchlist",
							mediaType,
							mediaId: "123",
							createdAt: "2024-01-01T00:00:00.000Z",
						},
					),
				).resolves.toBeUndefined();

				expect(errorSpy).toHaveBeenCalledWith(
					expect.stringContaining("skipping item"),
					expect.any(TmdbNotFoundError),
				);
				expect(upsert).not.toHaveBeenCalled();
				expect(mockPrismaService.listItem.upsert).not.toHaveBeenCalled();
				errorSpy.mockRestore();
			},
		);
	});

	describe("deleteListItemRecord", () => {
		it("should delete a list item record by rkey", async () => {
			mockPrismaService.listItem.deleteMany.mockResolvedValue({
				count: 1,
			});

			await service.deleteListItemRecord("did:plc:test", "testtid123");

			expect(mockPrismaService.listItem.deleteMany).toHaveBeenCalledWith({
				where: { userDid: "did:plc:test", rkey: "testtid123" },
			});
		});
	});
});
