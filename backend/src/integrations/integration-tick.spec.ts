import { expect, it, vi } from "vitest";
import { IntegrationError } from "./integration-error";
import { PopfeedSyncService } from "../popfeed-sync/popfeed-sync.service";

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
			updateMany: vi.fn(async () => ({ count: 1 })),
			update: vi.fn(async () => ({})),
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
		pushDevice: { findMany: vi.fn(async () => [{ token: "device" }]) },
		notificationDelivery: { upsert: vi.fn(async () => ({})) },
		$transaction: vi.fn(
			async (run: (tx: unknown) => unknown): Promise<unknown> => run(prisma),
		),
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

it("records a 429 and queues an opted-in warning without waiting for a worker scan", async () => {
	const { service, process, prisma } = fixture(["a"], false);
	process.mockRejectedValue(
		new IntegrationError("Too many requests.", 429, 300),
	);
	await service.tick();
	expect(prisma.$transaction).toHaveBeenCalledOnce();
	expect(prisma.integrationConnection.update).toHaveBeenCalledWith(
		expect.objectContaining({
			data: expect.objectContaining({
				lastError: "Rate limit reached. Sync will retry.",
				nextRunAt: expect.any(Date),
			}),
		}),
	);
	expect(prisma.pushDevice.findMany).toHaveBeenCalledWith({
		where: {
			userDid: "a",
			user: { notificationSettings: { is: { pushSyncErrors: true } } },
		},
		select: { token: true },
	});
	expect(prisma.notificationDelivery.upsert).toHaveBeenCalledWith(
		expect.objectContaining({
			create: expect.objectContaining({
				category: "SyncErrors",
				eventKey: expect.stringMatching(/^sync:a:.*:rate-limit$/),
				title: "Popfeed Sync hit a rate limit",
				url: "/integrations/popfeed",
			}),
		}),
	);
	prisma.integrationConnection.findUniqueOrThrow.mockResolvedValue({
		status: "active",
		lastError: "Rate limit reached. Sync will retry.",
		failingSince: new Date(),
	});
	await service.tick();
	expect(prisma.notificationDelivery.upsert).toHaveBeenCalledOnce();
});
