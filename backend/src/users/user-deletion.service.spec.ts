import { mockWatchCoordinator } from "../../test/watch-privacy";
import { isSyncBusy } from "../integrations/integration-error";
import { WatchAccountBusyError } from "../privacy/watch-account-lock";
import type { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { PrivateSettingsService } from "../pds/private-settings.service";
import { mockEnvironment } from "../../test/env";
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { BackendEnv } from "../config/env.schema";

const mockDeleteRecord = vi.fn();
const mockApplyWrites = vi.fn();
const mockListRecords = vi.fn();
const mockRemoveRepos = vi.fn();

vi.mock("@atproto/api", () => ({
	Agent: class {
		com = {
			atproto: {
				repo: {
					listRecords: mockListRecords,
					deleteRecord: mockDeleteRecord,
					applyWrites: mockApplyWrites,
				},
			},
		};
	},
}));

vi.mock("@atproto/tap", () => ({
	Tap: class {
		removeRepos = mockRemoveRepos;
	},
}));

import { PrismaService } from "../prisma/prisma.service";
import type { AuthService } from "../auth/auth.service";
import { UserDeletionService } from "./user-deletion.service";

type ApplyWrites = {
	writes: { $type: string; collection: string; rkey: string }[];
};

describe("UserDeletionService", () => {
	let service: UserDeletionService;

	const prisma = {
		privacyScope: { findMany: vi.fn().mockResolvedValue([]) },
		$transaction: vi.fn(),
		user: {
			findUnique: vi.fn(),
			delete: vi.fn(),
		},
		trackedMovie: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		trackedEpisode: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		follow: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		note: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		review: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		rating: {
			findMany: vi.fn(),
			count: vi.fn(),
		},
		publication: {
			findMany: vi.fn(),
		},
		backgroundJob: {
			findFirst: vi.fn(),
			findUnique: vi.fn(),
			create: vi.fn(),
			update: vi.fn(),
			updateMany: vi.fn(),
			deleteMany: vi.fn(),
		},
	} as unknown as PrismaService;

	const authService = {
		restore: vi.fn(),
		revoke: vi.fn(),
	} as unknown as AuthService;
	const config = mockEnvironment({
		get: vi.fn((key: string) => {
			if (key === "TAB_URL") return "http://tab:2480";
			if (key === "TAB_ADMIN_PASSWORD") return "test-password";
			return undefined;
		}),
	}) as unknown as BackendEnv;

	beforeEach(() => {
		vi.clearAllMocks();
		prisma.$transaction = vi
			.fn()
			.mockImplementation(
				(
					operations:
						| Promise<unknown>[]
						| ((tx: PrismaService) => Promise<unknown>),
				) =>
					Array.isArray(operations)
						? Promise.all(operations)
						: operations(prisma),
			);
		authService.restore = vi.fn();
		authService.revoke = vi.fn().mockResolvedValue(undefined);

		prisma.user.findUnique = vi.fn().mockResolvedValue({ did: "did:plc:test" });
		prisma.user.delete = vi.fn().mockResolvedValue(undefined);
		prisma.trackedMovie.findMany = vi.fn().mockResolvedValue([]);
		prisma.trackedMovie.count = vi.fn().mockResolvedValue(0);
		prisma.trackedEpisode.findMany = vi.fn().mockResolvedValue([]);
		prisma.trackedEpisode.count = vi.fn().mockResolvedValue(0);
		prisma.follow.findMany = vi.fn().mockResolvedValue([]);
		prisma.follow.count = vi.fn().mockResolvedValue(0);
		prisma.note.findMany = vi.fn().mockResolvedValue([]);
		prisma.note.count = vi.fn().mockResolvedValue(0);
		prisma.review.findMany = vi.fn().mockResolvedValue([]);
		prisma.review.count = vi.fn().mockResolvedValue(0);
		prisma.rating.findMany = vi.fn().mockResolvedValue([]);
		prisma.rating.count = vi.fn().mockResolvedValue(0);
		prisma.publication.findMany = vi.fn().mockResolvedValue([]);
		prisma.backgroundJob.findFirst = vi.fn().mockResolvedValue(null);
		prisma.backgroundJob.deleteMany = vi.fn().mockResolvedValue({ count: 0 });
		prisma.backgroundJob.create = vi.fn().mockResolvedValue({
			id: "job-1",
			type: "account_deletion",
			userDid: "did:plc:test",
			status: "queued",
			data: { deletePdsData: true, totalRecords: 1, deletedRecords: 0 },
			createdAt: new Date(),
		});

		mockListRecords.mockResolvedValue({ data: { records: [] } });
		mockDeleteRecord.mockResolvedValue(undefined);
		mockApplyWrites.mockResolvedValue(undefined);
		mockRemoveRepos.mockResolvedValue(undefined);

		service = new UserDeletionService(
			prisma,
			authService,
			config,
			new PrivateSettingsService(),
			mockWatchCoordinator(prisma),
		);
	});

	describe("deleteUserSync", () => {
		it("deletes a user without PDS cleanup", async () => {
			await service.deleteUserSync("did:plc:test");

			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
			// The OAuth session must be revoked too — it's a standalone table with
			// no FK cascade, so a deleted account would otherwise keep a live session.
			expect(authService.revoke).toHaveBeenCalledWith("did:plc:test");
			expect(
				vi.mocked(authService.revoke).mock.invocationCallOrder[0],
			).toBeLessThan(vi.mocked(prisma.user.delete).mock.invocationCallOrder[0]);
			expect(prisma.$transaction).toHaveBeenCalledOnce();
			expect(mockRemoveRepos).toHaveBeenCalledWith(["did:plc:test"]);
		});

		it("does not fail a completed deletion when Tab cleanup fails", async () => {
			mockRemoveRepos.mockRejectedValueOnce(new Error("Tab unavailable"));

			await expect(
				service.deleteUserSync("did:plc:test"),
			).resolves.toBeUndefined();

			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
		});

		it("preserves the user when session revocation fails", async () => {
			authService.revoke = vi.fn().mockRejectedValue(new Error("DB error"));

			await expect(service.deleteUserSync("did:plc:test")).rejects.toThrow(
				"DB error",
			);

			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.deleteMany).not.toHaveBeenCalled();
			// Revocation runs inside the deletion transaction, which rolls back.
		});

		it("keeps local deletion behind the active-job guard under the account lock", async () => {
			vi.mocked(prisma.backgroundJob.findFirst)
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce({
					id: "job-1",
					status: "waiting_retry",
				} as never);
			await expect(
				service.deleteUserSync("did:plc:test"),
			).rejects.toBeInstanceOf(ConflictException);
			expect(prisma.backgroundJob.findFirst).toHaveBeenLastCalledWith({
				where: {
					type: "account_deletion",
					userDid: "did:plc:test",
					status: { in: ["queued", "running", "waiting_retry"] },
				},
			});
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.user.delete).not.toHaveBeenCalled();
		});

		it("throws when user not found", async () => {
			prisma.user.findUnique = vi.fn().mockResolvedValue(null);

			await expect(service.deleteUserSync("did:plc:missing")).rejects.toThrow(
				NotFoundException,
			);
		});
	});

	describe("waiting for a running sync", () => {
		const integrations = () => ({
			trakt: { disconnectForDeletion: vi.fn().mockResolvedValue(undefined) },
			popfeed: { disconnectForDeletion: vi.fn().mockResolvedValue(undefined) },
			bingers: { disconnectForDeletion: vi.fn().mockResolvedValue(undefined) },
		});
		const withIntegrations = (
			watch: WatchPrivacyCoordinator,
			sync: ReturnType<typeof integrations>,
		) =>
			new UserDeletionService(
				prisma,
				authService,
				config,
				new PrivateSettingsService(),
				watch,
				sync.trakt as never,
				sync.popfeed as never,
				sync.bingers as never,
			);

		it("disconnects every Integration and waits for the account lock", async () => {
			const watch = mockWatchCoordinator(prisma);
			const sync = integrations();
			await withIntegrations(watch, sync).deleteUserSync("did:plc:test");
			expect(sync.trakt.disconnectForDeletion).toHaveBeenCalledWith(
				"did:plc:test",
			);
			expect(sync.bingers.disconnectForDeletion).toHaveBeenCalledWith(
				"did:plc:test",
			);
			expect(sync.popfeed.disconnectForDeletion).toHaveBeenCalledWith(
				"did:plc:test",
			);
			expect(
				sync.popfeed.disconnectForDeletion.mock.invocationCallOrder[0],
			).toBeLessThan(vi.mocked(prisma.user.delete).mock.invocationCallOrder[0]);
			expect(watch.stopForAccountDeletion).toHaveBeenCalledWith(
				"did:plc:test",
				{ wait: true },
			);
			expect(watch.deleteLocalAccount).toHaveBeenCalledWith(
				"did:plc:test",
				expect.any(Function),
				{ wait: true },
			);
		});

		it("keeps the session when the final account lock stays busy", async () => {
			const watch = mockWatchCoordinator(prisma);
			vi.mocked(watch.deleteLocalAccount).mockRejectedValueOnce(
				new WatchAccountBusyError(),
			);
			const error = await withIntegrations(watch, integrations())
				.deleteUserSync("did:plc:test")
				.catch((e: unknown) => e);
			expect(isSyncBusy(error)).toBe(true);
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.user.delete).not.toHaveBeenCalled();
		});

		it.each([
			["deleteUserSync", "stopForAccountDeletion"],
			["createDeletionJob", "withAccountLock"],
		] as const)(
			"%s reports SYNC_BUSY without deleting when the account stays locked",
			async (method, lock) => {
				const watch = mockWatchCoordinator(prisma);
				vi.mocked(watch[lock]).mockRejectedValueOnce(
					new WatchAccountBusyError(),
				);
				const service = withIntegrations(watch, integrations());
				const result =
					method === "deleteUserSync"
						? service.deleteUserSync("did:plc:test")
						: service.createDeletionJob("did:plc:test", true);
				const error = await result.catch((e: unknown) => e);
				expect(isSyncBusy(error)).toBe(true);
				expect(prisma.user.delete).not.toHaveBeenCalled();
				expect(prisma.backgroundJob.create).not.toHaveBeenCalled();
			},
		);

		it("creates the deletion job after disconnecting every Integration", async () => {
			const watch = mockWatchCoordinator(prisma);
			const sync = integrations();
			await withIntegrations(watch, sync).createDeletionJob(
				"did:plc:test",
				true,
			);
			expect(sync.trakt.disconnectForDeletion).toHaveBeenCalled();
			expect(sync.popfeed.disconnectForDeletion).toHaveBeenCalled();
			expect(watch.withAccountLock).toHaveBeenCalledWith(
				"did:plc:test",
				expect.any(Function),
				{ wait: true, operationName: "account-deletion.createDeletionJob" },
			);
		});
	});

	describe("createDeletionJob", () => {
		it("creates a deletion job with record counts", async () => {
			prisma.trackedMovie.count = vi.fn().mockResolvedValue(5);
			prisma.trackedEpisode.count = vi.fn().mockResolvedValue(10);
			prisma.rating.count = vi.fn().mockResolvedValue(6);
			prisma.follow.count = vi.fn().mockResolvedValue(3);
			prisma.note.count = vi.fn().mockResolvedValue(2);
			prisma.review.count = vi.fn().mockResolvedValue(4);

			await service.createDeletionJob("did:plc:test", true);

			expect(prisma.backgroundJob.create).toHaveBeenCalledWith({
				data: expect.objectContaining({
					type: "account_deletion",
					userDid: "did:plc:test",
					status: "queued",
					data: expect.objectContaining({
						// 5 + 10 + 6 ratings + 3 + 2 + 4 + 1 profile
						deletePdsData: true,
						totalRecords: 31,
						deletedRecords: 0,
					}),
				}),
			});
		});

		it("throws when user not found", async () => {
			prisma.user.findUnique = vi.fn().mockResolvedValue(null);

			await expect(
				service.createDeletionJob("did:plc:missing", true),
			).rejects.toThrow(NotFoundException);
		});

		it("rejects when a deletion is already in progress", async () => {
			prisma.backgroundJob.findFirst = vi.fn().mockResolvedValue({
				id: "existing-job",
				status: "running",
			});

			await expect(
				service.createDeletionJob("did:plc:test", true),
			).rejects.toThrow(ConflictException);
		});
	});

	describe("processNextDeletionJob (async worker)", () => {
		// Make findFirst (the worker's pickup query) and findUnique (the per-job
		// load) both return the same job record.
		function queueJob(data: Record<string, unknown>) {
			const job = {
				id: "job-1",
				userDid: "did:plc:test",
				status: "queued",
				startedAt: null,
				data,
			};
			prisma.backgroundJob.findFirst = vi.fn().mockResolvedValue(job);
			prisma.backgroundJob.findUnique = vi.fn().mockResolvedValue(job);
			return job;
		}

		it("advances through a PDS collection across multiple worker ticks", async () => {
			const job = queueJob({
				deletePdsData: true,
				totalRecords: 251,
				deletedRecords: 0,
			});
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			const episodeRkeys = new Set(
				Array.from({ length: 250 }, (_, index) => `episode-${index}`),
			);

			mockListRecords.mockImplementation(
				({ collection, cursor }: { collection: string; cursor?: string }) => {
					const start = Number(cursor ?? 0);
					const page =
						collection === "xyz.opnshelf.episode"
							? [...episodeRkeys].slice(start, start + 100)
							: [];
					return {
						data: {
							records: page.map((rkey) => ({
								uri: `at://did:plc:test/${collection}/${rkey}`,
							})),
							cursor:
								collection === "xyz.opnshelf.episode" &&
								start + page.length < episodeRkeys.size
									? String(start + page.length)
									: undefined,
						},
					};
				},
			);
			mockApplyWrites.mockImplementation(({ writes }: ApplyWrites) => {
				for (const { rkey } of writes) episodeRkeys.delete(rkey);
			});
			prisma.backgroundJob.update = vi.fn().mockImplementation(({ data }) => {
				if (data.data) job.data = data.data;
				if (data.status) job.status = data.status;
				return job;
			});

			for (let tick = 0; tick < 4 && episodeRkeys.size > 0; tick++) {
				await service.processNextDeletionJob();
			}
			await service.processNextDeletionJob();

			expect(episodeRkeys.size).toBe(0);
			expect(
				mockApplyWrites.mock.calls.map(([input]) => input.writes.length),
			).toEqual([200, 50]);
			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
			expect(job.data).toEqual(
				expect.objectContaining({
					currentStep: "completed",
					deletedRecords: 251,
				}),
			);
		});

		it("advances through managed blog mirrors across multiple worker ticks", async () => {
			const job = queueJob({
				deletePdsData: true,
				totalRecords: 251,
				deletedRecords: 0,
				currentStep: "blog_mirrors",
			});
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			const mirrorRows = Array.from({ length: 250 }, (_, index) => ({
				rkey: `mirror-${String(index).padStart(3, "0")}`,
			}));
			const remaining = new Set(mirrorRows.map(({ rkey }) => rkey));
			prisma.review.findMany = vi.fn().mockResolvedValue(mirrorRows);
			mockApplyWrites.mockImplementation(({ writes }: ApplyWrites) => {
				for (const { collection, rkey } of writes) {
					expect(collection).toBe("site.standard.document");
					expect(remaining.delete(rkey)).toBe(true);
				}
			});
			prisma.backgroundJob.update = vi.fn().mockImplementation(({ data }) => {
				if (data.data) job.data = data.data;
				if (data.status) job.status = data.status;
				return job;
			});

			for (let tick = 0; tick < 4 && remaining.size > 0; tick++) {
				await service.processNextDeletionJob();
			}

			expect(remaining.size).toBe(0);
		});

		it("runs the full PDS pipeline, then revokes the session and deletes the user", async () => {
			queueJob({ deletePdsData: true, totalRecords: 1, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			mockListRecords.mockImplementation(
				({ collection }: { collection: string }) => ({
					data: {
						records:
							collection === "xyz.opnshelf.movie"
								? [{ uri: `at://did:plc:test/${collection}/m1` }]
								: collection === "xyz.opnshelf.rating"
									? [{ uri: `at://did:plc:test/${collection}/r1` }]
									: [],
					},
				}),
			);

			await service.processNextDeletionJob();

			expect(mockDeleteRecord).toHaveBeenCalledWith(
				expect.objectContaining({ rkey: "m1" }),
			);
			// Ratings must be cleaned from the PDS too (previously orphaned).
			expect(mockDeleteRecord).toHaveBeenCalledWith(
				expect.objectContaining({ rkey: "r1" }),
			);
			expect(mockDeleteRecord).toHaveBeenCalledWith(
				expect.objectContaining({ rkey: "self" }),
			);
			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
			expect(authService.revoke).toHaveBeenCalledWith("did:plc:test");
			expect(
				vi.mocked(authService.revoke).mock.invocationCallOrder[0],
			).toBeLessThan(vi.mocked(prisma.user.delete).mock.invocationCallOrder[0]);
			expect(prisma.$transaction).toHaveBeenCalledOnce();
			expect(prisma.backgroundJob.update).toHaveBeenLastCalledWith({
				where: { id: "job-1" },
				data: {
					status: "completed",
					completedAt: expect.any(Date),
					data: expect.objectContaining({ currentStep: "completed" }),
				},
			});
			expect(
				vi.mocked(prisma.user.delete).mock.invocationCallOrder[0],
			).toBeLessThan(
				vi
					.mocked(prisma.backgroundJob.update)
					.mock.invocationCallOrder.at(-1) ?? 0,
			);
		});

		it("fails the job and preserves the user when session revocation fails", async () => {
			queueJob({ deletePdsData: false, totalRecords: 0, deletedRecords: 0 });
			authService.revoke = vi.fn().mockRejectedValue(new Error("DB error"));

			await service.processNextDeletionJob();

			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.deleteMany).not.toHaveBeenCalled();
			// Revocation runs inside the deletion transaction, which rolls back.
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						status: "failed",
						lastError: "DB error",
					}),
				}),
			);
		});

		it("fails the job without recreating sessions when user deletion fails", async () => {
			queueJob({ deletePdsData: false, totalRecords: 0, deletedRecords: 0 });
			prisma.user.delete = vi
				.fn()
				.mockRejectedValue(new Error("delete failed"));

			await service.processNextDeletionJob();

			expect(authService.revoke).toHaveBeenCalledOnce();
			expect(prisma.backgroundJob.update).not.toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({ status: "completed" }),
				}),
			);
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						status: "failed",
						lastError: "delete failed",
					}),
				}),
			);
		});

		it("deletes library items and review likes from the PDS", async () => {
			queueJob({ deletePdsData: true, totalRecords: 1, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			mockListRecords.mockImplementation(
				({ collection }: { collection: string }) => ({
					data: {
						records: [
							...(collection === "xyz.opnshelf.library.item"
								? [{ uri: `at://did:plc:test/${collection}/library-1` }]
								: []),
							...(collection === "xyz.opnshelf.review.like"
								? [{ uri: `at://did:plc:test/${collection}/like-1` }]
								: []),
						],
					},
				}),
			);

			await service.processNextDeletionJob();

			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:test",
				collection: "xyz.opnshelf.library.item",
				rkey: "library-1",
			});
			expect(mockDeleteRecord).toHaveBeenCalledWith({
				repo: "did:plc:test",
				collection: "xyz.opnshelf.review.like",
				rkey: "like-1",
			});
		});

		it("stops after the per-tick batch and reschedules as waiting_retry", async () => {
			queueJob({ deletePdsData: true, totalRecords: 250, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			const movieRkeys = Array.from({ length: 250 }, (_, i) => `m${i}`);
			mockListRecords.mockImplementation(
				({ collection, cursor }: { collection: string; cursor?: string }) => {
					if (collection !== "xyz.opnshelf.movie") {
						return { data: { records: [] } };
					}
					const start = Number(cursor ?? 0);
					const page = movieRkeys.slice(start, start + 100);
					return {
						data: {
							records: page.map((rkey) => ({
								uri: `at://did:plc:test/${collection}/${rkey}`,
							})),
							cursor:
								start + page.length < movieRkeys.length
									? String(start + page.length)
									: undefined,
						},
					};
				},
			);

			await service.processNextDeletionJob();

			// DELETION_BATCH_SIZE: one tick deletes at most 200 records, then yields.
			expect(mockApplyWrites).toHaveBeenCalledOnce();
			expect(mockApplyWrites.mock.calls[0][0].writes).toHaveLength(200);
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						status: "waiting_retry",
						nextRunAt: expect.any(Date),
					}),
				}),
			);
		});

		it("resumes from the persisted step, skipping already-deleted steps", async () => {
			queueJob({
				deletePdsData: true,
				totalRecords: 6,
				deletedRecords: 5,
				currentStep: "profile",
			});
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			prisma.trackedMovie.findMany = vi
				.fn()
				.mockResolvedValue([{ rkey: "m1" }]);

			await service.processNextDeletionJob();

			// "movies" precedes "profile" in the pipeline — it must be skipped, so
			// its records are never re-listed or re-deleted.
			expect(prisma.trackedMovie.findMany).not.toHaveBeenCalled();
			expect(mockDeleteRecord).not.toHaveBeenCalledWith(
				expect.objectContaining({ rkey: "m1" }),
			);
			expect(mockDeleteRecord).toHaveBeenCalledWith(
				expect.objectContaining({ rkey: "self" }),
			);
			expect(prisma.user.delete).toHaveBeenCalled();
		});

		it("fails the job when the session can't be restored, leaving the user intact", async () => {
			queueJob({ deletePdsData: true, totalRecords: 1, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue(null);

			await service.processNextDeletionJob();

			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						status: "failed",
						lastError: expect.stringContaining("session expired"),
					}),
				}),
			);
		});

		it("waits for the PDS retry window and resumes remaining episodes", async () => {
			const job = queueJob({
				deletePdsData: true,
				totalRecords: 3,
				deletedRecords: 0,
				rateLimitRetries: 6,
			});
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			const remaining = new Set(["first", "second"]);
			mockListRecords.mockImplementation(({ collection }) => ({
				data: {
					records:
						collection === "xyz.opnshelf.episode"
							? [...remaining].map((rkey) => ({
									uri: `at://did:plc:test/${collection}/${rkey}`,
								}))
							: [],
				},
			}));
			let rateLimited = false;
			mockDeleteRecord.mockImplementation(({ rkey }) => {
				if (rkey === "second" && !rateLimited) {
					rateLimited = true;
					throw {
						status: 429,
						error: "RateLimitExceeded",
						headers: { "retry-after": "900" },
					};
				}
				remaining.delete(rkey);
			});
			let nextRunAt: Date | undefined;
			prisma.backgroundJob.update = vi.fn().mockImplementation(({ data }) => {
				if (data.data) job.data = data.data;
				if (data.status) job.status = data.status;
				if (data.nextRunAt) nextRunAt = data.nextRunAt;
				return job;
			});
			prisma.backgroundJob.findFirst = vi
				.fn()
				.mockImplementation(
					async ({ where }: { where: { nextRunAt: { lte: Date } } }) => {
						return !nextRunAt || nextRunAt <= where.nextRunAt.lte ? job : null;
					},
				);

			const earliestRetry = Date.now() + 900_000;
			await service.processNextDeletionJob();

			expect(job.status).toBe("waiting_retry");
			expect(nextRunAt?.getTime()).toBeGreaterThanOrEqual(earliestRetry);
			expect(job.data).toMatchObject({
				currentStep: "episodes",
				deletedRecords: 1,
				rateLimitRetries: 1,
			});
			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(authService.revoke).not.toHaveBeenCalled();
			await service.processNextDeletionJob();
			expect(mockDeleteRecord).toHaveBeenCalledTimes(2);

			// Make the persisted retry eligible without issuing an early retry.
			nextRunAt = new Date(0);
			await service.processNextDeletionJob();

			expect(mockDeleteRecord.mock.calls.map(([input]) => input.rkey)).toEqual([
				"first",
				"second",
				"second",
				"self",
			]);
			expect(remaining.size).toBe(0);
			expect(job.status).toBe("completed");
			expect(job.data.deletedRecords).toBe(3);
			expect(authService.revoke).toHaveBeenCalledWith("did:plc:test");
			expect(prisma.user.delete).toHaveBeenCalledTimes(1);
		});

		it("leaves the account intact when consecutive throttles exhaust retries", async () => {
			queueJob({
				deletePdsData: true,
				totalRecords: 2,
				deletedRecords: 1,
				currentStep: "episodes",
				rateLimitRetries: 6,
			});
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			mockListRecords.mockRejectedValue({ status: 429 });

			await service.processNextDeletionJob();

			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.update).toHaveBeenLastCalledWith({
				where: { id: "job-1" },
				data: {
					status: "failed",
					completedAt: expect.any(Date),
					lastError: expect.stringContaining("kept rate limiting"),
				},
			});
		});

		it("fails the job when a PDS record cannot be deleted", async () => {
			queueJob({ deletePdsData: true, totalRecords: 1, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			mockListRecords.mockImplementation(
				({ collection }: { collection: string }) => ({
					data: {
						records:
							collection === "xyz.opnshelf.movie"
								? [{ uri: `at://did:plc:test/${collection}/m1` }]
								: [],
					},
				}),
			);
			mockDeleteRecord.mockRejectedValue(new Error("PDS timed out"));

			await service.processNextDeletionJob();

			expect(prisma.user.delete).not.toHaveBeenCalled();
			expect(authService.revoke).not.toHaveBeenCalled();
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({
						status: "failed",
						lastError: expect.stringContaining("PDS timed out"),
					}),
				}),
			);
		});

		it("treats Tranquil's missing-record response as an idempotent delete", async () => {
			queueJob({ deletePdsData: true, totalRecords: 1, deletedRecords: 0 });
			authService.restore = vi.fn().mockResolvedValue({ did: "did:plc:test" });
			mockDeleteRecord.mockRejectedValue({
				error: "InvalidRequest",
				status: 400,
				message: "Delete target record does not exist",
			});

			await service.processNextDeletionJob();

			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
		});

		it("skips PDS deletion entirely when deletePdsData is false", async () => {
			queueJob({ deletePdsData: false, totalRecords: 0, deletedRecords: 0 });

			await service.processNextDeletionJob();

			expect(authService.restore).not.toHaveBeenCalled();
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(prisma.user.delete).toHaveBeenCalledWith({
				where: { did: "did:plc:test" },
			});
			expect(authService.revoke).toHaveBeenCalledWith("did:plc:test");
			expect(prisma.backgroundJob.update).toHaveBeenCalledWith(
				expect.objectContaining({
					data: expect.objectContaining({ status: "completed" }),
				}),
			);
		});

		it("does nothing when no deletion job is queued", async () => {
			prisma.backgroundJob.findFirst = vi.fn().mockResolvedValue(null);

			await service.processNextDeletionJob();

			expect(prisma.backgroundJob.findUnique).not.toHaveBeenCalled();
			expect(prisma.user.delete).not.toHaveBeenCalled();
		});
	});

	describe("deleting PDS records in batches", () => {
		const DID = "did:plc:test";
		const MOVIES = "xyz.opnshelf.movie";
		const EPISODES = "xyz.opnshelf.episode";
		const LIST_ITEMS = "xyz.opnshelf.list.item";
		const DOCUMENTS = "site.standard.document";
		const PROFILE = "xyz.opnshelf.profile";
		const refused = { status: 500, message: "Internal Server Error" };
		const noAnswer = { status: 1, message: "fetch failed" };

		let repo: Map<string, Set<string>>;
		let job: { status: string; data: Record<string, unknown> } & Record<
			string,
			unknown
		>;
		const badRecords = new Set<string>();

		const keys = (prefix: string, count: number) =>
			Array.from(
				{ length: count },
				(_, i) => `${prefix}${String(i).padStart(4, "0")}`,
			);
		const left = (collection: string) => [...(repo.get(collection) ?? [])];
		const listed = (collection: string) =>
			mockListRecords.mock.calls.filter(
				([input]) => input.collection === collection,
			).length;
		const accountDeleted = () =>
			vi.mocked(prisma.user.delete).mock.calls.length > 0;

		function remove(collection: string, rkeys: string[]) {
			const records = repo.get(collection);
			// Like the PDS: a batch is applied whole or not at all.
			if (rkeys.some((rkey) => badRecords.has(rkey))) throw refused;
			if (rkeys.some((rkey) => !records?.has(rkey)))
				throw { status: 400, message: "Delete target record does not exist" };
			for (const rkey of rkeys) records?.delete(rkey);
		}

		function start(
			records: Record<string, string[]>,
			data: Record<string, unknown> = {},
		) {
			repo = new Map(
				Object.entries({ [PROFILE]: ["self"], ...records }).map(([c, r]) => [
					c,
					new Set(r),
				]),
			);
			job = {
				id: "job-1",
				userDid: DID,
				status: "queued",
				startedAt: null,
				data: {
					deletePdsData: true,
					totalRecords: 1,
					deletedRecords: 0,
					...data,
				},
			};
		}

		async function run(maxTicks = 20) {
			let ticks = 0;
			while (
				ticks < maxTicks &&
				!["completed", "failed"].includes(job.status)
			) {
				await service.processNextDeletionJob();
				ticks++;
			}
			return ticks;
		}

		beforeEach(() => {
			badRecords.clear();
			authService.restore = vi.fn().mockResolvedValue({ did: DID });
			prisma.backgroundJob.findFirst = vi.fn(async () => job) as never;
			prisma.backgroundJob.findUnique = vi.fn(async () => job) as never;
			prisma.backgroundJob.update = vi.fn(async ({ data }) => {
				job = { ...job, ...JSON.parse(JSON.stringify(data)) };
				return job;
			}) as never;
			mockListRecords.mockImplementation(
				async ({ repo: did, collection, limit, cursor }) => {
					expect(did).toBe(DID);
					const all = left(collection).filter((r) => !cursor || r > cursor);
					const page = all.slice(0, limit);
					return {
						data: {
							records: page.map((rkey) => ({
								uri: `at://${DID}/${collection}/${rkey}`,
							})),
							cursor: page.length < all.length ? page.at(-1) : undefined,
						},
					};
				},
			);
			mockDeleteRecord.mockImplementation(
				async ({ repo: did, collection, rkey }) => {
					expect(did).toBe(DID);
					remove(collection, [rkey]);
				},
			);
			mockApplyWrites.mockImplementation(async ({ repo: did, writes }) => {
				expect(did).toBe(DID);
				expect(writes.length).toBeLessThanOrEqual(200);
				for (const { $type } of writes)
					expect($type).toBe("com.atproto.repo.applyWrites#delete");
				remove(
					writes[0].collection,
					writes.map((write: { rkey: string }) => write.rkey),
				);
			});
		});

		it("lists only what one tick can delete", async () => {
			start({ [EPISODES]: keys("e", 1000) });
			await service.processNextDeletionJob();

			expect(listed(EPISODES)).toBe(2);
			expect(mockApplyWrites).toHaveBeenCalledOnce();
			expect(left(EPISODES)).toEqual(keys("e", 1000).slice(200));
			expect(job.status).toBe("waiting_retry");
		});

		it("counts list items into the total once and keeps the progress exact", async () => {
			start({ [LIST_ITEMS]: keys("i", 450) });
			await service.processNextDeletionJob();
			expect(job.data).toMatchObject({
				totalRecords: 451,
				deletedRecords: 200,
			});

			await run();
			expect(job.status).toBe("completed");
			expect(job.data).toMatchObject({
				totalRecords: 451,
				deletedRecords: 451,
			});
		});

		it("deletes everything around a refused record and then fails", async () => {
			start({
				[MOVIES]: keys("m", 450),
				[EPISODES]: keys("e", 30),
				[LIST_ITEMS]: keys("i", 30),
			});
			badRecords.add("m0003");
			await run();

			expect(job.status).toBe("failed");
			expect(job.lastError).toContain("movies record m0003");
			expect(left(MOVIES)).toEqual(["m0003"]);
			expect(left(EPISODES)).toEqual([]);
			expect(left(LIST_ITEMS)).toEqual([]);
			expect(left(PROFILE)).toEqual(["self"]);
			expect(job.data.deletedRecords).toBe(449 + 30 + 30);
			expect(accountDeleted()).toBe(false);
		});

		it("deletes a record the PDS refused only the first time", async () => {
			start({ [MOVIES]: keys("m", 3) });
			badRecords.add("m0001");
			const list = mockListRecords.getMockImplementation();
			mockListRecords.mockImplementation(async (input) => {
				if (input.collection === EPISODES) badRecords.clear();
				return list?.(input);
			});
			await run();

			expect(left(MOVIES)).toEqual([]);
			expect(job.status).toBe("completed");
			expect(job.data.deletedRecords).toBe(4);
		});

		it("stops quickly when the PDS refuses every delete", async () => {
			start({ [MOVIES]: keys("m", 200), [EPISODES]: keys("e", 30) });
			for (const rkey of keys("m", 200)) badRecords.add(rkey);
			await run();

			expect(job.status).toBe("failed");
			expect(job.data.deletedRecords).toBe(0);
			expect(
				mockApplyWrites.mock.calls.length + mockDeleteRecord.mock.calls.length,
			).toBe(22);
			expect(accountDeleted()).toBe(false);
		});

		it("recovers when the reply to an applied batch is lost", async () => {
			start({ [EPISODES]: keys("e", 45) });
			mockApplyWrites.mockImplementationOnce(async () => {
				repo.set(EPISODES, new Set());
				throw noAnswer;
			});
			await run();

			expect(job.status).toBe("completed");
			expect(job.data.deletedRecords).toBe(46);
		});

		it("fails without splitting on when the PDS stays unreachable", async () => {
			start({ [EPISODES]: keys("e", 200) });
			mockApplyWrites.mockRejectedValue(noAnswer);
			await run();

			expect(mockApplyWrites).toHaveBeenCalledTimes(2);
			expect(mockDeleteRecord).not.toHaveBeenCalled();
			expect(job.status).toBe("failed");
			expect(accountDeleted()).toBe(false);
			mockApplyWrites.mockReset();
		});

		it("resumes after a crash between the PDS delete and the job update", async () => {
			// The PDS is a full batch ahead of the persisted progress.
			start(
				{ [EPISODES]: keys("e", 450).slice(200) },
				{
					currentStep: "episodes",
					totalRecords: 451,
					// Written by a worker from before batches; no longer read.
					stepBaseline: 0,
				},
			);
			await run();

			expect(job.status).toBe("completed");
			expect(left(EPISODES)).toEqual([]);
			expect(job.data.deletedRecords).toBe(251);
		});

		it("deletes records that appear in a collection it already finished", async () => {
			start({ [MOVIES]: keys("m", 3), [LIST_ITEMS]: keys("i", 250) });
			await service.processNextDeletionJob();
			expect(left(MOVIES)).toEqual([]);
			repo.get(MOVIES)?.add("late");

			await run();
			expect(left(MOVIES)).toEqual([]);
			expect(job.status).toBe("completed");
		});

		it("keeps moving when a rate limit has room for less than a batch", async () => {
			start({ [EPISODES]: keys("e", 200) });
			let room = 0;
			const apply = mockApplyWrites.getMockImplementation();
			mockApplyWrites.mockImplementation(async (input) => {
				if (input.writes.length > room)
					throw { status: 429, headers: { "retry-after": "1" } };
				room -= input.writes.length;
				await apply?.(input);
			});

			for (let tick = 0; tick < 40 && job.status !== "completed"; tick++) {
				room = 60;
				await service.processNextDeletionJob();
				expect(accountDeleted()).toBe(left(EPISODES).length === 0);
				expect(job.status).not.toBe("failed");
			}
			expect(left(EPISODES)).toEqual([]);
			expect(job.status).toBe("completed");
			expect(job.data.deletedRecords).toBe(201);
		});

		it("remembers a refused blog mirror and leaves other documents alone", async () => {
			start({
				[DOCUMENTS]: [...keys("r", 3), "someone-elses-article"],
				[LIST_ITEMS]: keys("i", 250),
			});
			const rows = keys("r", 3).map((rkey) => ({ rkey }));
			prisma.review.findMany = vi
				.fn()
				.mockResolvedValueOnce(rows)
				// Ingestion removed the local Reviews after their records went.
				.mockResolvedValue([]);
			badRecords.add("r0001");
			await run();

			expect(job.status).toBe("failed");
			expect(job.lastError).toContain("blog_mirrors record r0001");
			expect(left(DOCUMENTS)).toEqual(["r0001", "someone-elses-article"]);
			expect(left(LIST_ITEMS)).toEqual([]);
			expect(accountDeleted()).toBe(false);
		});

		it("deletes blog mirrors whose local Reviews are gone a tick later", async () => {
			start({
				"xyz.opnshelf.review": keys("r", 250),
				[DOCUMENTS]: [...keys("r", 250), "someone-elses-article"],
			});
			prisma.review.findMany = vi.fn(async () =>
				left("xyz.opnshelf.review").map((rkey) => ({ rkey })),
			) as never;
			await run();

			expect(job.status).toBe("completed");
			expect(left(DOCUMENTS)).toEqual(["someone-elses-article"]);
		});

		it("waits for a rate limit that follows a refused blog mirror", async () => {
			start(
				{ [DOCUMENTS]: ["bad", "good"] },
				{ currentStep: "profile", pendingMirrors: ["bad", "good"] },
			);
			badRecords.add("bad");
			mockDeleteRecord.mockImplementation(async ({ rkey }) => {
				if (rkey === "good") throw { status: 429 };
				throw refused;
			});
			await service.processNextDeletionJob();

			expect(job.status).toBe("waiting_retry");
			expect(job.data.pendingMirrors).toEqual(["bad", "good"]);
		});

		it("hands undeleted blog mirrors to the retry after a failed job", async () => {
			prisma.backgroundJob.findFirst = vi
				.fn()
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce({
					status: "failed",
					data: { deletePdsData: true, pendingMirrors: ["r0001"] },
				});
			await service.createDeletionJob(DID, true);

			expect(prisma.backgroundJob.create).toHaveBeenCalledWith({
				data: expect.objectContaining({
					data: expect.objectContaining({ pendingMirrors: ["r0001"] }),
				}),
			});
		});

		it("completes for an account without any records", async () => {
			start({ [PROFILE]: [] });
			expect(await run()).toBe(1);
			expect(job.status).toBe("completed");
			expect(mockApplyWrites).not.toHaveBeenCalled();
		});
	});

	describe("reapStaleRunningJobs", () => {
		it("resets crash-orphaned running jobs back to waiting_retry", async () => {
			prisma.backgroundJob.updateMany = vi.fn().mockResolvedValue({ count: 2 });

			await service.reapStaleRunningJobs();

			expect(prisma.backgroundJob.updateMany).toHaveBeenCalledWith(
				expect.objectContaining({
					where: expect.objectContaining({
						status: "running",
						updatedAt: { lt: expect.any(Date) },
					}),
					data: expect.objectContaining({
						status: "waiting_retry",
						nextRunAt: expect.any(Date),
					}),
				}),
			);
		});
	});
});
