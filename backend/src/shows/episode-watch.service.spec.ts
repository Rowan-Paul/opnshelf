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
import { watchOperation } from "../privacy/watch-operation";

vi.mock("../prisma/prisma.service", () => ({
	PrismaService: vi.fn(),
}));

const mockGetRecord = vi.fn();
const mockPutRecord = vi.fn();
const mockDeleteRecord = vi.fn();
const mockApplyWrites = vi.fn();
vi.mock("@atproto/api", () => ({
	Agent: vi.fn(
		class {
			com = {
				atproto: {
					repo: {
						putRecord: mockPutRecord,
						getRecord: mockGetRecord,
						deleteRecord: mockDeleteRecord,
						applyWrites: mockApplyWrites,
					},
				},
			};
		},
	),
}));

vi.mock("../lexicons/xyz/opnshelf/episode", () => ({
	main: {
		build: vi.fn((data: Record<string, unknown>) => ({
			$type: "xyz.opnshelf.episode",
			...data,
		})),
	},
	$nsid: "xyz.opnshelf.episode",
}));

import { ColorExtractionService } from "../movies/color-extraction.service";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import { isBackground, runInBackground } from "../tmdb/tmdb-pacer";
import { EpisodeWatchService } from "./episode-watch.service";
import { ShowCatalogueService } from "./show-catalogue.service";
import { ShowsTmdbService } from "./shows-tmdb.service";

const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("EpisodeWatchService", () => {
	let service: EpisodeWatchService;

	const mockPrismaService = {
		trackedEpisode: {
			updateMany: vi.fn(),
			findMany: vi.fn(),
			findFirst: vi.fn(),
			upsert: vi.fn(),
			create: vi.fn(),
			createMany: vi.fn(),
			delete: vi.fn(),
			deleteMany: vi.fn(),
		},
		show: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			update: vi.fn(),
		},
		season: {
			findMany: vi.fn(),
			upsert: vi.fn(),
		},
		episode: {
			findMany: vi.fn(),
			upsert: vi.fn(),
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
		mockGetRecord.mockReset();
		mockDeleteRecord.mockReset();
		mockApplyWrites.mockReset();
		mockFetch.mockReset();
		mockPrismaService.trackedEpisode.findMany.mockResolvedValue([]);
		mockPrismaService.season.findMany.mockResolvedValue([]);
		mockPrismaService.episode.findMany.mockResolvedValue([]);

		const module: TestingModule = await Test.createTestingModule({
			providers: [
				EpisodeWatchService,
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

		service = module.get<EpisodeWatchService>(EpisodeWatchService);
	});

	describe("markEpisodeWatched", () => {
		it("should create episode AT Protocol record", async () => {
			const mockSession = { did: "did:plc:abc123" };
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.episode/abc",
					cid: "cid123",
				},
			});

			const result = await service.markEpisodeWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				1,
				2,
			);

			expect(mockPutRecord).toHaveBeenCalledWith(
				expect.objectContaining({
					collection: "xyz.opnshelf.episode",
					record: expect.objectContaining({
						$type: "xyz.opnshelf.episode",
						showId: "123",
						seasonNumber: 1,
						episodeNumber: 2,
					}),
				}),
			);
			expect(result.rkey).toBeDefined();
		});

		it.each(["public", "private"] as const)(
			"confirms the original %s Watch on socket failure without replay",
			async (visibility) => {
				const did = "did:plc:abc123";

				mockPutRecord.mockRejectedValue(new Error("UND_ERR_SOCKET error"));
				mockGetRecord.mockImplementation(async ({ collection, rkey }) => ({
					data: {
						uri:
							visibility === "private"
								? `at:space/${did}/xyz.opnshelf.watches/self/${did}/${collection}/${rkey}`
								: `at://${did}/${collection}/${rkey}`,
						cid: "confirmed",
						value: mockPutRecord.mock.calls[0][0].record,
					},
				}));
				const result = await watchOperation.run(
					{ did, visibility, signal: new AbortController().signal },
					() => service.markEpisodeWatched(did, { did }, "123", 1, 2, null),
				);
				expect(result.cid).toBe("confirmed");
				expect(mockPutRecord).toHaveBeenCalledTimes(1);
				expect(mockGetRecord).toHaveBeenCalledExactlyOnceWith({
					repo: did,
					collection: "xyz.opnshelf.episode",
					rkey: result.rkey,
				});
			},
		);

		it.each([
			"absent",
			"mismatched value",
			"mismatched URI",
			"non-socket failure",
		])("keeps the original error for %s", async (scenario) => {
			const did = "did:plc:abc123";
			const error = new Error(
				scenario === "non-socket failure"
					? "Rate Limit Exceeded"
					: "UND_ERR_SOCKET error",
			);
			mockPutRecord.mockRejectedValue(error);
			mockGetRecord.mockImplementation(async ({ collection, rkey }) => {
				if (scenario === "absent") throw new Error("RecordNotFound");
				const record = mockPutRecord.mock.calls[0][0].record;
				return {
					data: {
						uri: `at://${did}/${collection}/${scenario === "mismatched URI" ? "other" : rkey}`,
						cid: "confirmed",
						value: {
							...record,
							episodeNumber:
								scenario === "mismatched value" ? 9 : record.episodeNumber,
						},
					},
				};
			});
			await expect(
				service.markEpisodeWatched(did, { did }, "123", 1, 2),
			).rejects.toBe(error);
			expect(mockPutRecord).toHaveBeenCalledTimes(1);
			expect(mockGetRecord).toHaveBeenCalledTimes(
				scenario === "non-socket failure" ? 0 : 1,
			);
		});

		it("omits watchedAt when an undated Watch is requested", async () => {
			mockPutRecord.mockResolvedValue({
				data: {
					uri: "at://did:plc:abc123/xyz.opnshelf.episode/rkey",
					cid: "cid",
				},
			});

			const result = await service.markEpisodeWatched(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"123",
				1,
				2,
				null,
			);

			expect(result.record).not.toHaveProperty("watchedAt");
			expect(mockPutRecord.mock.calls[0][0].record).not.toHaveProperty(
				"watchedAt",
			);
		});
	});

	describe("markSeasonWatched (bulk)", () => {
		const mockSession = { did: "did:plc:abc123" };

		// Every TMDB fetch resolves to one generic body that satisfies
		// getSeasonDetails (.episodes), getShowDetails (.id/.name) and
		// syncShowMetadata (.seasons === []), so we don't sequence fetches.
		const stubTmdb = (episodeCount: number) => {
			const episodes = Array.from({ length: episodeCount }, (_, i) => ({
				episode_number: i + 1,
				season_number: 1,
				air_date: "2020-01-01",
			}));
			mockFetch.mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						id: 123,
						name: "Test Show",
						episodes,
						seasons: [],
						results: [],
					}),
			});
			mockPrismaService.show.upsert.mockResolvedValue({ showId: "123" });
			mockColorExtractionService.extractColorsFromPoster.mockResolvedValue(
				null,
			);
			mockPrismaService.trackedEpisode.createMany.mockResolvedValue({
				count: episodeCount,
			});
		};

		const okApplyWrites = () =>
			mockApplyWrites.mockResolvedValue({
				data: { results: [], commit: { cid: "c" } },
				headers: {},
			});

		it("batches episodes into applyWrites calls of 200 and reports the full count", async () => {
			stubTmdb(250);
			okApplyWrites();

			const result = await service.markSeasonWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				1,
			);

			// 250 episodes => two batches (200 + 50), not 250 putRecord calls.
			expect(mockApplyWrites).toHaveBeenCalledTimes(2);
			expect(mockApplyWrites.mock.calls[0][0].writes).toHaveLength(200);
			expect(mockApplyWrites.mock.calls[1][0].writes).toHaveLength(50);
			expect(mockPutRecord).not.toHaveBeenCalled();
			// One bulk insert of every written episode.
			expect(mockPrismaService.trackedEpisode.createMany).toHaveBeenCalledTimes(
				1,
			);
			expect(
				mockPrismaService.trackedEpisode.createMany.mock.calls[0][0].data,
			).toHaveLength(250);
			expect(result).toEqual({ count: 250, requested: 250 });
		});

		it("stops at the failing batch and reports a partial count", async () => {
			stubTmdb(250);
			mockApplyWrites
				.mockResolvedValueOnce({
					data: { results: [], commit: { cid: "c" } },
					headers: {},
				})
				.mockRejectedValueOnce({ status: 429 });

			const result = await service.markSeasonWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				1,
			);

			expect(mockApplyWrites).toHaveBeenCalledTimes(2);
			// Only the first batch's 200 episodes were indexed.
			expect(
				mockPrismaService.trackedEpisode.createMany.mock.calls[0][0].data,
			).toHaveLength(200);
			expect(result).toEqual({ count: 200, requested: 250 });
		});

		it("writes and indexes an undated season", async () => {
			stubTmdb(2);
			okApplyWrites();

			await service.markSeasonWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				1,
				null,
			);

			for (const write of mockApplyWrites.mock.calls[0][0].writes) {
				expect(write.value).not.toHaveProperty("watchedAt");
			}
			expect(mockPrismaService.trackedEpisode.createMany).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.arrayContaining([
						expect.objectContaining({ watchedDate: null }),
					]),
				}),
			);
		});
	});

	describe("markShowWatched (bulk)", () => {
		it("writes and indexes an undated show", async () => {
			mockFetch.mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						id: 123,
						name: "Test Show",
						number_of_seasons: 1,
						seasons: [],
						episodes: [
							{
								episode_number: 1,
								season_number: 1,
								air_date: "2020-01-01",
							},
						],
						results: [],
					}),
			});
			mockApplyWrites.mockResolvedValue({ data: { results: [] }, headers: {} });
			mockPrismaService.show.upsert.mockResolvedValue({ showId: "123" });
			mockPrismaService.trackedEpisode.createMany.mockResolvedValue({
				count: 1,
			});

			await service.markShowWatched(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"123",
				null,
			);

			expect(
				mockApplyWrites.mock.calls[0][0].writes[0].value,
			).not.toHaveProperty("watchedAt");
			expect(mockPrismaService.trackedEpisode.createMany).toHaveBeenCalledWith(
				expect.objectContaining({
					data: [expect.objectContaining({ watchedDate: null })],
				}),
			);
		});
	});

	describe("stalled catalogue refresh (#926)", () => {
		const did = "did:plc:abc123";
		const session = { did };
		const saves: Array<
			[string, () => Promise<unknown>, "createMany" | "upsert"]
		> = [
			[
				"show",
				() => service.markShowWatched(did, session, "123"),
				"createMany",
			],
			[
				"season",
				() => service.markSeasonWatched(did, session, "123", 1),
				"createMany",
			],
			[
				"episode",
				() =>
					service.indexTrackedEpisode(
						"at://x",
						"cid",
						"rkey",
						did,
						"123",
						1,
						1,
						undefined,
					),
				"upsert",
			],
		];

		beforeEach(() => {
			vi.useFakeTimers();
			mockFetch.mockResolvedValue({
				ok: true,
				json: () =>
					Promise.resolve({
						id: 123,
						name: "Test Show",
						number_of_seasons: 1,
						seasons: [],
						episodes: [
							{ episode_number: 1, season_number: 1, air_date: "2020-01-01" },
						],
						results: [],
					}),
			});
			mockApplyWrites.mockResolvedValue({ data: { results: [] }, headers: {} });
			mockPrismaService.show.upsert.mockResolvedValue({ showId: "123" });
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		it.each(saves)(
			"still indexes and returns a %s save",
			async (_scope, save, write) => {
				const sync = vi
					.spyOn(ShowCatalogueService.prototype, "syncShowMetadata")
					.mockReturnValue(new Promise(() => {}));
				const done = vi.fn();
				const result = save().then(done);

				await vi.advanceTimersByTimeAsync(2_900);
				expect(sync).toHaveBeenCalledTimes(1);
				expect(done).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(200);
				await result;
				expect(mockPrismaService.trackedEpisode[write]).toHaveBeenCalledTimes(
					1,
				);

				// A second save is not held longer either. The catalogue service makes
				// it join the stalled sync instead of starting another.
				const again = save();
				await vi.advanceTimersByTimeAsync(3_100);
				await again;
			},
		);

		it("does not leave a save waiting on a sync run's background refresh", async () => {
			const lanes: boolean[] = [];
			vi.spyOn(
				ShowCatalogueService.prototype,
				"syncShowMetadata",
			).mockImplementation(() => {
				lanes.push(isBackground());
				return isBackground() ? new Promise(() => {}) : Promise.resolve();
			});
			void runInBackground(() => service.markShowWatched(did, session, "123"));
			await vi.advanceTimersByTimeAsync(100);
			const done = vi.fn();
			void service.markShowWatched(did, session, "123").then(done);
			await vi.advanceTimersByTimeAsync(100);

			expect(lanes).toEqual([true, false]);
			expect(done).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(3_100);
		});

		it("does not make a save join the background sync of the same Show", async () => {
			const readShow = ShowsTmdbService.prototype.getShowDetails;
			const stalled = vi.fn();
			vi.spyOn(ShowsTmdbService.prototype, "getShowDetails").mockImplementation(
				function (this: ShowsTmdbService, id, options) {
					if (!isBackground() || !options?.fresh)
						return readShow.call(this, id, options);
					stalled();
					return new Promise(() => {});
				},
			);
			void runInBackground(() => service.markShowWatched(did, session, "123"));
			await vi.advanceTimersByTimeAsync(100);
			expect(stalled).toHaveBeenCalledTimes(1);

			const done = vi.fn();
			void service.markShowWatched(did, session, "123").then(done);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(done).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(3_100);
		});

		it("waits for a healthy refresh so progress is current", async () => {
			let finish!: () => void;
			vi.spyOn(
				ShowCatalogueService.prototype,
				"syncShowMetadata",
			).mockReturnValue(
				new Promise((resolve) => {
					finish = resolve;
				}),
			);
			const done = vi.fn();
			const result = service.markShowWatched(did, session, "123").then(done);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(done).not.toHaveBeenCalled();
			finish();
			await result;
			expect(done).toHaveBeenCalledWith({ count: 1, requested: 1 });
			expect(vi.getTimerCount()).toBe(0);
		});
	});

	describe("markShowWatched index deadlock", () => {
		const showResponse = {
			ok: true,
			json: () =>
				Promise.resolve({
					id: 123,
					name: "Test Show",
					number_of_seasons: 1,
					seasons: [],
					episodes: [
						{ episode_number: 1, season_number: 1, air_date: "2020-01-01" },
					],
					results: [],
				}),
		};
		const deadlock = () =>
			new Prisma.PrismaClientKnownRequestError("deadlock", {
				code: "P2034",
				clientVersion: "test",
			});

		beforeEach(() => {
			mockFetch.mockResolvedValue(showResponse);
			mockApplyWrites.mockResolvedValue({ data: { results: [] }, headers: {} });
			mockPrismaService.show.upsert.mockResolvedValue({ showId: "123" });
		});

		it("retries the index INSERT when it loses a deadlock to the ingester", async () => {
			mockPrismaService.trackedEpisode.createMany
				.mockRejectedValueOnce(deadlock())
				.mockResolvedValueOnce({ count: 1 });

			const result = await service.markShowWatched(
				"did:plc:abc123",
				{ did: "did:plc:abc123" },
				"123",
				null,
			);

			expect(result).toEqual({ count: 1, requested: 1 });
			expect(mockPrismaService.trackedEpisode.createMany).toHaveBeenCalledTimes(
				2,
			);
		});

		it("gives up after repeated deadlocks", async () => {
			mockPrismaService.trackedEpisode.createMany
				.mockRejectedValueOnce(deadlock())
				.mockRejectedValueOnce(deadlock())
				.mockRejectedValueOnce(deadlock());

			await expect(
				service.markShowWatched(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"123",
					null,
				),
			).rejects.toMatchObject({ code: "P2034" });
			expect(mockPrismaService.trackedEpisode.createMany).toHaveBeenCalledTimes(
				3,
			);
		});
	});

	describe("removeTrackedEpisodeById", () => {
		const session = { did: "did:plc:abc123" };

		it("deletes the record and the local row", async () => {
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue({
				id: "te1",
				rkey: "rk1",
			});
			mockDeleteRecord.mockResolvedValue({});
			mockPrismaService.trackedEpisode.deleteMany.mockResolvedValue({
				count: 0,
			});

			await service.removeTrackedEpisodeById("did:plc:abc123", session, "te1");

			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.episode",
				rkey: "rk1",
			});
			expect(mockPrismaService.trackedEpisode.deleteMany).toHaveBeenCalledWith({
				where: { id: "te1" },
			});
		});

		it("succeeds without writing when the entry is already gone", async () => {
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue(null);

			await expect(
				service.removeTrackedEpisodeById("did:plc:abc123", session, "te1"),
			).resolves.toBeUndefined();
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(
				mockPrismaService.trackedEpisode.deleteMany,
			).not.toHaveBeenCalled();
		});
	});

	describe("unmarkEpisodeWatched", () => {
		it("logs confirmed absences separately from unconfirmed deletions in the same request", async () => {
			const logger = vi
				.spyOn(Logger.prototype, "log")
				.mockImplementation(() => {});
			try {
				mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
					{ rkey: "private-a" },
					{ rkey: "private-b" },
					{ rkey: "private-c" },
				]);
				const error = new Error("private upstream body");
				mockApplyWrites.mockRejectedValueOnce(error);
				mockDeleteRecord
					.mockResolvedValueOnce({})
					.mockRejectedValueOnce({ error: "RecordNotFound" })
					.mockRejectedValueOnce(error);
				await expect(
					requestContext.run(
						{ requestId: "server-id", clientRequestId: "client-id" },
						() =>
							service.unmarkEpisodeWatched(
								"did:plc:abc123",
								{ did: "did:plc:abc123" },
								"123",
								"all",
							),
					),
				).rejects.toBe(error);
				const record = JSON.parse(String(logger.mock.lastCall?.[0]));
				expect(record).toEqual({
					event: "watch_delete.pds_outcome",
					requestId: "server-id",
					clientRequestId: "client-id",
					mode: "all",
					scope: "show",
					targeted: 3,
					confirmedAbsent: 2,
					unconfirmed: 1,
					elapsedMs: expect.any(Number),
				});
				expect(mockDeleteRecord).toHaveBeenCalledTimes(3);
			} finally {
				logger.mockRestore();
			}
		});

		it("should delete latest episode record in latest mode", async () => {
			const mockSession = { did: "did:plc:abc123" };
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue({
				id: "1",
				rkey: "rk1",
			});

			await service.unmarkEpisodeWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"latest",
			);

			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:abc123",
				collection: "xyz.opnshelf.episode",
				rkey: "rk1",
			});
			expect(mockPrismaService.trackedEpisode.deleteMany).toHaveBeenCalledWith({
				where: { userDid: "did:plc:abc123", rkey: { in: ["rk1"] } },
			});
		});

		it("should delete all episode records in all mode", async () => {
			const mockSession = { did: "did:plc:abc123" };
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ id: "1", rkey: "rk1" },
				{ id: "2", rkey: "rk2" },
			]);

			const result = await service.unmarkEpisodeWatched(
				"did:plc:abc123",
				mockSession,
				"123",
				"all",
			);

			expect(mockApplyWrites).toHaveBeenCalledExactlyOnceWith({
				repo: "did:plc:abc123",
				writes: ["rk1", "rk2"].map((rkey) => ({
					$type: "com.atproto.repo.applyWrites#delete",
					collection: "xyz.opnshelf.episode",
					rkey,
				})),
			});
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(
				mockPrismaService.trackedEpisode.deleteMany,
			).toHaveBeenCalledExactlyOnceWith({
				where: { userDid: "did:plc:abc123", rkey: { in: ["rk1", "rk2"] } },
			});
			expect(result).toEqual({ showId: "123", mode: "all", deletedCount: 2 });
		});

		describe("with a repository that applies a batch whole or not at all", () => {
			const did = "did:plc:abc123";
			const keys = (count: number) =>
				Array.from({ length: count }, (_, i) => `rk${i}`);
			let records: Set<string>;
			let rows: Set<string>;

			function start(indexed: string[], missing: string[] = []) {
				rows = new Set(indexed);
				records = new Set(indexed.filter((rkey) => !missing.includes(rkey)));
				mockPrismaService.trackedEpisode.findMany.mockResolvedValue(
					indexed.map((rkey) => ({ rkey })),
				);
				mockPrismaService.trackedEpisode.deleteMany.mockImplementation(
					async ({ where }: { where: { rkey: { in: string[] } } }) => {
						for (const rkey of where.rkey.in) rows.delete(rkey);
					},
				);
				mockApplyWrites.mockImplementation(applyBatch);
				mockDeleteRecord.mockImplementation(
					async ({ rkey }: { rkey: string }) => {
						records.delete(rkey);
					},
				);
			}
			async function applyBatch({ writes }: { writes: { rkey: string }[] }) {
				if (writes.some(({ rkey }) => !records.has(rkey))) {
					throw Object.assign(
						new Error("Delete target record does not exist"),
						{ status: 400, error: "InvalidRequest" },
					);
				}
				for (const { rkey } of writes) records.delete(rkey);
			}
			const remove = () =>
				service.unmarkEpisodeWatched(did, { did }, "123", "all");

			afterEach(() => {
				mockApplyWrites.mockReset();
				mockDeleteRecord.mockReset();
				mockPrismaService.trackedEpisode.deleteMany.mockReset();
			});

			it("removes 450 Watches in three batches, each with one local delete", async () => {
				start(keys(450));
				await expect(remove()).resolves.toMatchObject({ deletedCount: 450 });
				expect(
					mockApplyWrites.mock.calls.map(([call]) => call.writes.length),
				).toEqual([200, 200, 50]);
				expect(mockDeleteRecord).not.toHaveBeenCalled();
				expect(
					mockPrismaService.trackedEpisode.deleteMany,
				).toHaveBeenCalledTimes(3);
				expect(records.size).toBe(0);
				expect(rows.size).toBe(0);
			});

			it("does not treat a batch rejected for one missing record as deleted", async () => {
				start(keys(200), ["rk45"]);
				await expect(remove()).resolves.toMatchObject({ deletedCount: 200 });
				expect(records.size).toBe(0);
				expect(rows.size).toBe(0);
				// Only the part holding the missing record is deleted one by one.
				expect(mockApplyWrites).toHaveBeenCalledTimes(11);
				expect(mockDeleteRecord).toHaveBeenCalledTimes(20);
			});

			it("settles a batch whose reply was lost after it was applied", async () => {
				start(keys(30));
				mockApplyWrites.mockImplementationOnce(async (input) => {
					await applyBatch(input);
					throw new Error("socket closed");
				});
				await expect(remove()).resolves.toMatchObject({ deletedCount: 30 });
				expect(records.size).toBe(0);
				expect(rows.size).toBe(0);
			});

			it("keeps only the Watches that fail and still removes later batches", async () => {
				start(keys(250));
				const failure = new Error("network unavailable");
				mockApplyWrites.mockImplementation(async (input) => {
					if (input.writes.some((w: { rkey: string }) => w.rkey === "rk7"))
						throw failure;
					return applyBatch(input);
				});
				mockDeleteRecord.mockImplementation(async ({ rkey }) => {
					if (rkey === "rk7") throw failure;
					records.delete(rkey);
				});
				await expect(remove()).rejects.toBe(failure);
				expect([...records]).toEqual(["rk7"]);
				expect([...rows]).toEqual(["rk7"]);
			});

			it("stops at a rate limit, keeps the rest and says so", async () => {
				start(keys(450));
				let writes = 0;
				const limited = async (apply: () => Promise<void>) => {
					if (++writes > 1)
						throw { status: 429, headers: { "retry-after": "90" } };
					await apply();
				};
				mockApplyWrites.mockImplementation((input) =>
					limited(() => applyBatch(input)),
				);
				mockDeleteRecord.mockImplementation(() => limited(async () => {}));
				await expect(remove()).rejects.toMatchObject({
					status: 429,
					retrySeconds: 90,
					response: { code: "PDS_WRITE_RATE_LIMITED" },
				});
				expect(writes).toBe(2);
				expect(records.size).toBe(250);
				expect(rows).toEqual(records);
			});

			it("stops at a rate limit halfway through the smaller parts", async () => {
				start(keys(450), ["rk3"]);
				mockDeleteRecord.mockImplementation(async ({ rkey }) => {
					if (rkey === "rk5") throw { status: 429 };
					records.delete(rkey);
				});
				await expect(remove()).rejects.toMatchObject({ status: 429 });
				expect(mockApplyWrites).toHaveBeenCalledTimes(2);
				expect(mockDeleteRecord).toHaveBeenCalledTimes(6);
				expect(rows.size).toBe(445);
				expect(rows).toEqual(records);
			});

			it("deletes only Episode Watches from the User's own repository", async () => {
				start(keys(250), ["rk0"]);
				await remove();
				for (const [call] of mockApplyWrites.mock.calls) {
					expect(call.repo).toBe(did);
					for (const write of call.writes)
						expect(write).toEqual({
							$type: "com.atproto.repo.applyWrites#delete",
							collection: "xyz.opnshelf.episode",
							rkey: expect.stringMatching(/^rk\d+$/),
						});
				}
				mockApplyWrites.mockClear();
				await expect(
					service.unmarkEpisodeWatched("did:plc:other", { did }, "123", "all"),
				).rejects.toThrow("owner does not match");
				expect(mockApplyWrites).not.toHaveBeenCalled();
			});

			it("leaves a Watch marked during the removal alone", async () => {
				start(keys(3));
				mockApplyWrites.mockImplementationOnce(async (input) => {
					records.add("new");
					rows.add("new");
					return applyBatch(input);
				});
				await remove();
				expect([...records]).toEqual(["new"]);
				expect([...rows]).toEqual(["new"]);
			});
		});

		it("attempts the full batch but preserves rows for transient failures", async () => {
			const transient = new Error("network unavailable");
			mockPrismaService.trackedEpisode.findMany.mockResolvedValue([
				{ id: "1", rkey: "success" },
				{ id: "2", rkey: "missing" },
				{ id: "3", rkey: "transient" },
			]);
			mockApplyWrites.mockRejectedValueOnce(transient);
			mockDeleteRecord
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce({ error: "RecordNotFound" })
				.mockRejectedValueOnce(transient);

			await expect(
				service.unmarkEpisodeWatched(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"123",
					"all",
				),
			).rejects.toBe(transient);

			expect(mockDeleteRecord).toHaveBeenCalledTimes(3);
			expect(mockPrismaService.trackedEpisode.deleteMany.mock.calls).toEqual([
				[
					{
						where: {
							userDid: "did:plc:abc123",
							rkey: { in: ["success", "missing"] },
						},
					},
				],
			]);
		});

		it("preserves the latest local row when the PDS delete fails", async () => {
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue({
				id: "1",
				rkey: "rk1",
			});
			mockDeleteRecord.mockRejectedValue(new Error("network unavailable"));

			await expect(
				service.unmarkEpisodeWatched(
					"did:plc:abc123",
					{ did: "did:plc:abc123" },
					"123",
					"latest",
				),
			).rejects.toThrow("network unavailable");
			expect(
				mockPrismaService.trackedEpisode.deleteMany,
			).not.toHaveBeenCalled();
		});
	});
	describe("date corrections", () => {
		it("scopes lookup to the owner and rejects missing/foreign Watches", async () => {
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue(null);
			await expect(
				service.updateEpisodeWatchDate(
					"owner",
					{ did: "owner" },
					"watch",
					null,
				),
			).rejects.toThrow("Watch not found");
			expect(mockPrismaService.trackedEpisode.findFirst).toHaveBeenCalledWith({
				where: { id: "watch", userDid: "owner" },
			});
			expect(mockGetRecord).not.toHaveBeenCalled();
		});
		it("indexes the corrected date under the same Watch without changing counts", async () => {
			mockPrismaService.trackedEpisode.findFirst.mockResolvedValue({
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
			await service.updateEpisodeWatchDate(
				"owner",
				{ did: "owner" },
				"watch",
				null,
			);
			expect(mockPrismaService.trackedEpisode.updateMany).toHaveBeenCalledWith({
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
		await service.indexTrackedEpisode(
			"uri",
			"cid",
			"original-key",
			"owner",
			"1",
			1,
			1,
			undefined,
			true,
		);
		expect(mockPrismaService.trackedEpisode.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { userDid_rkey: { userDid: "owner", rkey: "original-key" } },
				update: {},
			}),
		);
	});
});
