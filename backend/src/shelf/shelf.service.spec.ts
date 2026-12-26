import { Test, type TestingModule } from "@nestjs/testing";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

import { PrismaService } from "../prisma/prisma.service";
import { ColorExtractionService } from "../movies/color-extraction.service";
import { ShelfService } from "./shelf.service";

describe("ShelfService", () => {
	let service: ShelfService;

	const mockPrismaService = {
		user: {
			findUnique: vi.fn(),
		},
		trackedMovie: {
			count: vi.fn(),
		},
		trackedEpisode: {
			count: vi.fn(),
		},
		$queryRaw: vi.fn(),
		movie: {
			findUnique: vi.fn(),
			update: vi.fn(),
		},
		show: {
			findUnique: vi.fn(),
			update: vi.fn(),
		},
	};

	const mockColorExtractionService = {
		extractColorsFromPoster: vi.fn(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				ShelfService,
				{ provide: PrismaService, useValue: mockPrismaService },
				{
					provide: ColorExtractionService,
					useValue: mockColorExtractionService,
				},
			],
		}).compile();

		service = module.get<ShelfService>(ShelfService);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each(["day", "show"] as const)(
		"limits %s previews to the same owner's group",
		async (mode) => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				timezone: "Europe/Amsterdam",
			});
			mockPrismaService.$queryRaw
				.mockResolvedValueOnce([{ total: 6 }])
				.mockResolvedValueOnce([]);
			const result = await service.getUserShelf(
				"did:plc:test",
				1,
				5,
				"episode",
				undefined,
				"desc",
				mode,
				"episode:anchor",
			);
			expect(result.hasNextPage).toBe(true);
			for (const [query] of mockPrismaService.$queryRaw.mock.calls) {
				expect(query.values).toContain("anchor");
				expect(query.sql).toContain('anchor."userDid" = te."userDid"');
				expect(query.sql).toContain('anchor."showId" = te."showId"');
				expect(query.sql.includes("IS NOT DISTINCT FROM")).toBe(mode === "day");
			}
		},
	);
	it.each(["day", "show"] as const)(
		"keeps a single episode as a normal card when grouped by %s",
		async (mode) => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				timezone: "Europe/Amsterdam",
			});
			mockPrismaService.$queryRaw
				.mockResolvedValueOnce([{ total: 1 }])
				.mockResolvedValueOnce([
					{
						trackedId: "episode:3",
						type: "episode",
						showId: "42",
						seasonNumber: 1,
						episodeNumber: 3,
						groupedEpisodes: 1,
						groupedWatches: 1,
						watchCount: 2n,
					},
				]);
			const result = await service.getUserShelf(
				"did:plc:test",
				1,
				24,
				"episode",
				undefined,
				"desc",
				mode,
			);
			expect(result.items[0].data).toMatchObject({
				groupedEpisodes: undefined,
				episodeNumber: 3,
				watchCount: 2,
			});
		},
	);

	it("keeps the Watch list for a rewatched single episode", async () => {
		mockPrismaService.$queryRaw
			.mockResolvedValueOnce([{ total: 1 }])
			.mockResolvedValueOnce([
				{
					trackedId: "episode:3",
					type: "episode",
					showId: "42",
					seasonNumber: 1,
					episodeNumber: 3,
					groupedEpisodes: 1,
					groupedWatches: 2,
					watchCount: 2n,
				},
			]);
		const result = await service.getUserShelf(
			"did:plc:test",
			1,
			24,
			"episode",
			undefined,
			"desc",
			"show",
		);
		expect(result.items[0].data).toMatchObject({ groupedEpisodes: 1 });
	});

	it("reads the Shelf in UTC when the saved timezone is invalid", async () => {
		mockPrismaService.user.findUnique.mockResolvedValue({
			timezone: "Not/AZone",
		});
		mockPrismaService.$queryRaw
			.mockResolvedValueOnce([{ total: 1 }])
			.mockResolvedValueOnce([]);
		const result = await service.getUserShelf(
			"did:plc:test",
			1,
			24,
			"episode",
			undefined,
			"desc",
			"day",
			undefined,
			true,
		);
		expect(result.shelfToday).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		for (const [query] of mockPrismaService.$queryRaw.mock.calls) {
			expect(query.values).toContain("UTC");
			expect(query.values).not.toContain("Not/AZone");
		}
	});

	it.each(["day", "show"] as const)(
		"groups episodes by %s before paging",
		async (mode) => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				timezone: "Europe/Amsterdam",
			});
			mockPrismaService.$queryRaw
				.mockResolvedValueOnce([{ total: 2 }])
				.mockResolvedValueOnce([
					{
						trackedId: "episode:3",
						type: "episode",
						showId: "42",
						seasonNumber: 1,
						episodeNumber: 3,
						groupedEpisodes: 3,
						groupedWatches: 3,
						watchCount: 1n,
					},
				]);
			const result = await service.getUserShelf(
				"did:plc:test",
				1,
				1,
				"episode",
				"Haven",
				"desc",
				mode,
			);
			expect(result.totalPages).toBe(2);
			expect(result.items[0].data).toMatchObject({ groupedEpisodes: 3 });
			for (const [query] of mockPrismaService.$queryRaw.mock.calls) {
				expect(query.values.includes("Europe/Amsterdam")).toBe(mode === "day");
				expect(query.values).toContain("%Haven%");
				expect(query.sql).toContain('GROUP BY te."showId"');
			}
			expect(mockPrismaService.$queryRaw.mock.calls[1][0].sql).toContain(
				"COUNT(DISTINCT",
			);
		},
	);

	it("should return mixed shelf items with page metadata", async () => {
		mockPrismaService.trackedMovie.count.mockResolvedValue(1);
		mockPrismaService.trackedEpisode.count.mockResolvedValue(1);
		mockPrismaService.$queryRaw.mockResolvedValue([
			{
				trackedId: "tracked-movie-1",
				type: "movie",
				watchedDate: new Date("2024-01-10T00:00:00.000Z"),
				createdAt: new Date("2024-01-10T00:00:00.000Z"),
				watchCount: 3n,
				colors: { primary: "#111111" },
				movieId: "movie-1",
				showId: null,
				title: "Movie One",
				posterPath: "/movie-one.jpg",
				backdropPath: null,
				releaseYear: 2024,
				releaseDate: new Date("2024-01-01T00:00:00.000Z"),
				seasonNumber: null,
				episodeNumber: null,
				firstAirYear: null,
				firstAirDate: null,
				overview: "Movie overview",
			},
			{
				trackedId: "tracked-episode-1",
				type: "episode",
				watchedDate: null,
				createdAt: new Date("2024-01-09T00:00:00.000Z"),
				watchCount: 2n,
				colors: { primary: "#222222" },
				movieId: null,
				showId: "show-1",
				title: "Show One",
				posterPath: "/show-one.jpg",
				backdropPath: null,
				releaseYear: null,
				releaseDate: null,
				seasonNumber: 2,
				episodeNumber: 4,
				firstAirYear: 2023,
				firstAirDate: new Date("2023-04-01T00:00:00.000Z"),
				overview: "Episode overview",
			},
		]);

		const result = await service.getUserShelf("did:plc:test", 1, 20);

		expect(mockPrismaService.movie.findUnique).not.toHaveBeenCalled();
		expect(mockPrismaService.show.findUnique).not.toHaveBeenCalled();
		expect(
			mockColorExtractionService.extractColorsFromPoster,
		).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			total: 2,
			page: 1,
			pageSize: 20,
			totalPages: 1,
			hasPreviousPage: false,
			hasNextPage: false,
		});
		expect(result.items).toHaveLength(2);
		expect(result.items[0]).toMatchObject({
			type: "movie",
			data: {
				movieId: "movie-1",
				title: "Movie One",
				watchCount: 3,
			},
		});
		expect(result.items[1]).toMatchObject({
			type: "episode",
			watchedDate: null,
			data: {
				showId: "show-1",
				seasonNumber: 2,
				episodeNumber: 4,
				watchCount: 2,
			},
		});
	});

	it("should clamp out-of-range page requests to the last page", async () => {
		mockPrismaService.trackedMovie.count.mockResolvedValue(25);
		mockPrismaService.trackedEpisode.count.mockResolvedValue(0);
		mockPrismaService.$queryRaw.mockResolvedValue([]);

		const result = await service.getUserShelf("did:plc:test", 99, 10);

		expect(result).toMatchObject({
			total: 25,
			page: 3,
			pageSize: 10,
			totalPages: 3,
			hasPreviousPage: true,
			hasNextPage: false,
		});
	});

	it("returns empty Shelf metadata with a clamped page size without reading rows", async () => {
		mockPrismaService.trackedMovie.count.mockResolvedValue(0);
		mockPrismaService.trackedEpisode.count.mockResolvedValue(0);

		expect(await service.getUserShelf("did:plc:test", 99, 100)).toEqual({
			items: [],
			total: 0,
			page: 1,
			pageSize: 50,
			totalPages: 0,
			hasPreviousPage: false,
			hasNextPage: false,
		});
		expect(mockPrismaService.$queryRaw).not.toHaveBeenCalled();
	});

	it("counts all matching Shelf items by owner day before pagination", async () => {
		mockPrismaService.user.findUnique.mockResolvedValue({
			timezone: "Europe/Amsterdam",
		});
		mockPrismaService.trackedMovie.count.mockResolvedValue(30);
		mockPrismaService.trackedEpisode.count.mockResolvedValue(2);
		mockPrismaService.$queryRaw.mockResolvedValue([
			{ type: "movie", movieId: "1", watchCount: 1n, dayCount: 32 },
		]);
		const result = await service.getUserShelf(
			"did:test",
			2,
			24,
			undefined,
			"test",
			"desc",
			undefined,
			undefined,
			true,
		);
		expect(result.shelfToday).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(result.items[0].data.dayCount).toBe(32);
		const sql = mockPrismaService.$queryRaw.mock.calls[0][0];
		// Counted over every entry, not over the page.
		expect(sql.sql).toMatch(
			/"localDay", COUNT\(\*\)::int AS "dayCount" FROM entries/,
		);
		expect(sql.values).toContain("Europe/Amsterdam");
		expect(sql.values).toContain("%test%");
	});
	it.each(["asc", "desc"] as const)(
		"should use deterministic %s ordering and the page window in the raw query",
		async (sortOrder) => {
			mockPrismaService.trackedMovie.count.mockResolvedValue(4);
			mockPrismaService.trackedEpisode.count.mockResolvedValue(2);
			mockPrismaService.$queryRaw.mockResolvedValue([]);

			await service.getUserShelf(
				"did:plc:test",
				2,
				3,
				undefined,
				undefined,
				sortOrder,
			);

			const sql = mockPrismaService.$queryRaw.mock.calls[0]?.[0];
			const queryText = Array.isArray(sql?.strings)
				? sql.strings.join(" ")
				: String(sql);

			expect(queryText).not.toContain("COALESCE");
			expect(queryText).toContain("ORDER BY");
			expect(queryText).toContain('shelf."watchedDate" IS NULL ASC');
			expect(queryText).toContain(
				`shelf."watchedDate" ${sortOrder.toUpperCase()} NULLS LAST`,
			);
			expect(queryText).toContain("OFFSET");
			expect(queryText).toContain("LIMIT");
			expect(sql.values).toContain(3);
			expect(queryText).not.toContain("OVER (");
		},
	);

	it.each([undefined, "day", "show"] as const)(
		"takes the page before joining the catalogue (grouped by %s)",
		async (mode) => {
			mockPrismaService.user.findUnique.mockResolvedValue({ timezone: "UTC" });
			mockPrismaService.trackedMovie.count.mockResolvedValue(4);
			mockPrismaService.trackedEpisode.count.mockResolvedValue(2);
			mockPrismaService.$queryRaw.mockResolvedValue([]);
			if (mode)
				mockPrismaService.$queryRaw.mockResolvedValueOnce([{ total: 2 }]);

			await service.getUserShelf(
				"did:plc:test",
				1,
				20,
				undefined,
				undefined,
				"desc",
				mode,
				undefined,
				true,
			);

			const sql: string =
				mockPrismaService.$queryRaw.mock.calls.at(-1)?.[0].sql;
			const [beforePage, afterPage] = sql.split(/OFFSET \? LIMIT \?/);
			expect(beforePage).not.toMatch(/"(Movie|Show|Episode)"/);
			for (const table of ["Movie", "Show", "Episode"])
				expect(afterPage).toContain(`LEFT JOIN "${table}"`);
		},
	);

	it("should return a 30-day activity summary with zero-filled days and matching totals", async () => {
		vi.useFakeTimers().setSystemTime(new Date("2024-03-10T12:00:00.000Z"));
		mockPrismaService.user.findUnique.mockResolvedValue({
			timezone: "America/New_York",
		});
		mockPrismaService.$queryRaw.mockResolvedValue([
			{ dayKey: "2024-02-10", count: 1 },
			{ dayKey: "2024-03-08", count: 2 },
			{ dayKey: "2024-03-09", count: 3 },
			{ dayKey: "2024-03-10", count: 4 },
		]);

		const result = await service.getUserActivitySummary("did:plc:test");

		expect(result.dailyActivity).toHaveLength(30);
		expect(result.dailyActivity[0]).toEqual({
			date: "2024-02-10",
			count: 1,
		});
		expect(result.dailyActivity[1]).toEqual({
			date: "2024-02-11",
			count: 0,
		});
		expect(result.dailyActivity.at(-1)).toEqual({
			date: "2024-03-10",
			count: 4,
		});
		expect(result.watchedLast30Days).toBe(10);
		expect(result.watchedLast7Days).toBe(9);
	});

	describe("getSyncStatus", () => {
		const did = "did:plc:test";
		const NOW = new Date("2024-03-10T12:00:00.000Z");

		beforeEach(() => {
			vi.useFakeTimers().setSystemTime(NOW);
			mockPrismaService.trackedMovie.count.mockResolvedValue(3);
			mockPrismaService.trackedEpisode.count.mockResolvedValue(7);
		});

		it("is not syncing when no backfill window was ever opened", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: null,
				lastIngestAt: null,
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(false);
			expect(result.trackedMovieCount).toBe(3);
			expect(result.trackedEpisodeCount).toBe(7);
		});

		it("syncs during the initial grace period while waiting for the first record", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: new Date(NOW.getTime() - 5_000),
				lastIngestAt: null,
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(true);
		});

		it("stops syncing once the initial grace period elapses with no records", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: new Date(NOW.getTime() - 25_000),
				lastIngestAt: null,
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(false);
		});

		it("keeps syncing while records are still arriving (within the quiet gap)", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: new Date(NOW.getTime() - 30_000),
				lastIngestAt: new Date(NOW.getTime() - 2_000),
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(true);
		});

		it("stops syncing once the stream goes quiet (past the quiet gap)", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: new Date(NOW.getTime() - 60_000),
				lastIngestAt: new Date(NOW.getTime() - 10_000),
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(false);
		});

		it("never reports syncing past the max window, even if records keep trickling", async () => {
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: new Date(NOW.getTime() - 130_000),
				lastIngestAt: new Date(NOW.getTime() - 1_000),
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(false);
		});

		it("treats a returning user with only old records as not syncing", async () => {
			// Re-login stamps backfillStartedAt=now but the last record is ancient,
			// so the user shouldn't see a syncing indicator.
			mockPrismaService.user.findUnique.mockResolvedValue({
				backfillStartedAt: NOW,
				lastIngestAt: new Date(NOW.getTime() - 86_400_000),
			});

			const result = await service.getSyncStatus(did);

			expect(result.isSyncing).toBe(false);
		});
	});

	it("should use the saved timezone when building the 30-day window", async () => {
		vi.useFakeTimers().setSystemTime(new Date("2024-03-10T01:30:00.000Z"));
		mockPrismaService.user.findUnique.mockResolvedValue({
			timezone: "America/Los_Angeles",
		});
		mockPrismaService.$queryRaw.mockResolvedValue([]);

		await service.getUserActivitySummary("did:plc:test");

		const sql = mockPrismaService.$queryRaw.mock.calls.at(-1)?.[0];
		const queryText = Array.isArray(sql?.strings)
			? sql.strings.join(" ")
			: String(sql);

		// Activity counts logged watches only: watchedDate-based, status =
		// 'watched', no createdAt fallback (see the Watch term in GLOSSARY.md).
		// Prisma persists DateTime as a timezone-less PostgreSQL TIMESTAMP whose
		// wall-clock value is UTC. Attach UTC before projecting into the owner's
		// timezone; otherwise a just-after-midnight watch is shifted backwards.
		expect(queryText).toContain(
			"(tm.\"watchedDate\" AT TIME ZONE 'UTC' AT TIME ZONE",
		);
		expect(queryText).toContain(
			"(te.\"watchedDate\" AT TIME ZONE 'UTC' AT TIME ZONE",
		);
		expect(queryText).toContain("\"status\" = 'watched'");
		expect(queryText).not.toContain("COALESCE");
		expect(queryText).toContain("AT TIME ZONE");
		expect(queryText).toContain("BETWEEN CAST(");
		expect(mockPrismaService.$queryRaw).toHaveBeenCalledWith(
			expect.objectContaining({
				values: [
					"America/Los_Angeles",
					"did:plc:test",
					"America/Los_Angeles",
					"did:plc:test",
					"2024-02-09",
					"2024-03-09",
				],
			}),
		);
	});
});
