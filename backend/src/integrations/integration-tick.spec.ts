import { expect, it, vi } from "vitest";
import { BingersSyncService } from "../bingers-sync/bingers-sync.service";
import { PopfeedSyncService } from "../popfeed-sync/popfeed-sync.service";
import { TraktSyncService } from "../trakt-sync/trakt-sync.service";
import { IntegrationError } from "./integration-error";

function fixture(ids: string[], reschedule = true) {
	const due = new Set(ids);
	const prisma = {
		integrationConnection: {
			findFirst: vi.fn(
				async ({ where }: { where: { id?: { notIn: string[] } } }) => {
					const id = [...due].find((d) => !where.id?.notIn.includes(d));
					return id ? { id, accountId: id, userDid: id } : null;
				},
			),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				due.has(where.id)
					? { id: where.id, accountId: where.id, userDid: where.id }
					: null,
			),
			updateMany: vi.fn(async (_args: { data: object }) => ({ count: 1 })),
			findUniqueOrThrow: vi.fn<
				() => Promise<{
					status: string;
					lastError: string | null;
					failingSince: Date | null;
				}>
			>(async () => ({
				status: "active",
				lastError: null,
				failingSince: null,
			})),
		},
	};
	const service = new PopfeedSyncService(
		prisma as never,
		{} as never,
		{} as never,
		{ NODE_ENV: "test" } as never,
		{} as never,
		{} as never,
		{} as never,
	);
	const process = vi.fn(async (c: { id: string }) => {
		if (reschedule) due.delete(c.id);
	});
	service["process"] = process as never;
	return { service, process, prisma };
}

it("runs every due connection in one tick instead of one per timer interval", async () => {
	const f = fixture(["a", "b", "c"]);
	await f.service.tick();
	expect(f.process.mock.calls.map(([c]) => c.id)).toEqual(["a", "b", "c"]);
});

it("runs a connection at most once per tick, even if it is still due afterwards", async () => {
	const f = fixture(["a", "b"], false);
	await f.service.tick();
	expect(f.process.mock.calls.map(([c]) => c.id)).toEqual(["a", "b"]);
});

it("records the 429 episode in the same write as provider backoff", async () => {
	const { service, process, prisma } = fixture(["a"], false);
	process.mockRejectedValue(
		new IntegrationError("Too many requests.", 429, 300),
	);
	await service.tick();
	expect(prisma.integrationConnection.updateMany).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({
				lastError: "Rate limit reached. Sync will retry.",
				nextRunAt: expect.any(Date),
				pendingRateLimitWarnings: { push: expect.any(Date) },
			}),
		}),
	);
	prisma.integrationConnection.updateMany.mockClear();
	prisma.integrationConnection.findUniqueOrThrow.mockResolvedValue({
		status: "active",
		lastError: "Rate limit reached. Sync will retry.",
		failingSince: new Date(),
	});
	await service.tick();
	expect(
		prisma.integrationConnection.updateMany.mock.calls.find(
			([args]) => "lastError" in args.data,
		)?.[0].data,
	).not.toHaveProperty("pendingRateLimitWarnings");
});

it("skips a connection that is no longer due after claiming its lease", async () => {
	const { service, process, prisma } = fixture(["a"]);
	prisma.integrationConnection.findUnique.mockResolvedValueOnce(null);
	await service.tick();
	expect(process).not.toHaveBeenCalled();
});

it.each([
	["Popfeed", PopfeedSyncService, false],
	["Bingers", BingersSyncService, false],
	["Trakt", TraktSyncService, true],
] as const)(
	"reads %s again after a resume or an expired lease only when it reuses reads",
	async (_name, Service, readsAgain) => {
		const remoteReadAt = new Date();
		const connection = {
			id: "a",
			accountId: "a",
			userDid: "a",
			status: "paused",
			initialised: true,
			accessToken: "fixture",
			refreshToken: "fixture",
			// The process that held this lease died.
			leaseUntil: new Date(0),
			remoteReadAt,
		};
		// Saved, so a run that yields leaves the invalidation to other processes.
		const updateMany = vi.fn(async ({ data }: { data: object }) => {
			Object.assign(connection, data);
			return { count: 1 };
		});
		const update = vi.fn(async (_args: { data: object }) => connection);
		const find = vi.fn(async () => ({ ...connection }));
		const service = new (Service as unknown as typeof PopfeedSyncService)(
			{
				integrationConnection: {
					findFirst: find,
					findUnique: find,
					findUniqueOrThrow: find,
					updateMany,
					update,
				},
			} as never,
			{} as never,
			{} as never,
			{ NODE_ENV: "test" } as never,
			{} as never,
			{} as never,
			{} as never,
		);
		const process = vi.fn(async (_c: { remoteReadAt: Date | null }) => {});
		Object.defineProperty(service, "configured", { value: true });
		Object.assign(service, {
			process,
			credentialed: () => true,
			status: async () => ({}),
		});

		await service.tick();
		expect(process.mock.calls[0][0].remoteReadAt).toEqual(
			readsAgain ? null : remoteReadAt,
		);

		await service.action("a", "resume");
		const resumed = update.mock.calls.find(
			([{ data }]) => "status" in data && data.status === "active",
		)?.[0].data;
		expect(resumed).toBeDefined();
		expect("remoteReadAt" in (resumed as object)).toBe(readsAgain);
	},
);
