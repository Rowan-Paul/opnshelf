import { expect, it, vi } from "vitest";
import { PdsWriteRateLimitException } from "../common/pds-request-error";
import type { BackgroundJob } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { listAddRetryJobId } from "./list-add-retry-policy";
import { ListAddRetryStore } from "./list-add-retry-store";

const did = "did:plc:fixture";
const target = {
	listRkey: "test-list",
	mediaType: "movie",
	mediaId: "128",
} as const;
const token = "0ca1c06f-a9f9-4ce8-92c7-aa9aa390768c";
const now = new Date("2026-12-06T20:00:00.000Z");
const nextRunAt = new Date("2026-12-06T20:15:00.000Z");
const data = {
	...target,
	recordKey: "3kjlgnsp4dx2w",
	offerToken: token,
	attempts: 0,
};
const row = (status: string): BackgroundJob => ({
	id: listAddRetryJobId(did, target.listRkey, target),
	userDid: did,
	type: "list_add_retry",
	status,
	data,
	nextRunAt,
	createdAt: now,
	updatedAt: now,
	startedAt: null,
	completedAt: null,
	lastError: null,
});

function harness(job: BackgroundJob | null = null) {
	const table = {
		findUnique: vi.fn().mockResolvedValue(job),
		findFirst: vi.fn().mockResolvedValue(job),
		count: vi.fn().mockResolvedValue(0),
		upsert: vi.fn(),
		updateMany: vi.fn().mockResolvedValue({ count: 1 }),
		deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
	};
	return {
		table,
		store: new ListAddRetryStore({
			backgroundJob: table,
		} as unknown as PrismaService),
	};
}

it("persists an offer but never queues a write without acceptance", async () => {
	const { store, table } = harness();
	expect(
		await store.offer(did, target, data.recordKey, { status: 429 }, now),
	).toBeNull();
	expect(table.upsert).not.toHaveBeenCalled();
	const offer = await store.offer(
		did,
		target,
		data.recordKey,
		new PdsWriteRateLimitException(900),
		now,
	);
	expect(offer?.notBefore).toBe(nextRunAt.toISOString());
	expect(table.upsert).toHaveBeenCalledWith(
		expect.objectContaining({
			create: expect.objectContaining({ status: "offered", nextRunAt }),
		}),
	);
	await store.due(now);
	expect(table.findFirst).toHaveBeenCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				status: "queued",
				nextRunAt: { lte: now },
			}),
		}),
	);
});

it("requires the current account-scoped offer token and leaves the cooldown unchanged", async () => {
	const { store, table } = harness(row("offered"));
	expect(await store.accept(did, target, "old-offer", now)).toBeNull();
	expect(table.updateMany).not.toHaveBeenCalled();
	expect(await store.accept(did, target, token, now)).toEqual({
		notBefore: nextRunAt.toISOString(),
		alreadyQueued: false,
	});
	expect(table.updateMany).toHaveBeenCalledWith({
		where: expect.objectContaining({
			userDid: did,
			status: "offered",
			updatedAt: now,
		}),
		data: { status: "queued" },
	});
});

it("uses compare-and-swap so a cancelled or superseded job cannot be claimed", async () => {
	const { store, table } = harness(row("queued"));
	table.updateMany.mockResolvedValueOnce({ count: 0 });
	expect(await store.claim(row("queued"), nextRunAt)).toBeNull();
	expect(table.updateMany).toHaveBeenCalledWith({
		where: expect.objectContaining({
			updatedAt: now,
			status: "queued",
			nextRunAt: { lte: nextRunAt },
		}),
		data: { status: "running", startedAt: nextRunAt },
	});
	await store.cancel(did, target);
	expect(table.deleteMany).toHaveBeenCalledWith({
		where: expect.objectContaining({
			userDid: did,
			status: { in: ["offered", "queued"] },
		}),
	});
});

it("reschedules another explicit 429 under the same key but never replays a dropped connection", async () => {
	const { store, table } = harness();
	await store.settle(
		row("running"),
		data,
		{ kind: "failed", error: new PdsWriteRateLimitException(60) },
		nextRunAt,
	);
	expect(table.updateMany).toHaveBeenLastCalledWith({
		where: expect.objectContaining({ status: "running" }),
		data: expect.objectContaining({
			status: "queued",
			nextRunAt: new Date("2026-12-06T20:16:00.000Z"),
			data: { ...data, attempts: 1 },
		}),
	});
	await store.settle(
		row("running"),
		data,
		{ kind: "failed", error: new Error("UND_ERR_SOCKET error") },
		nextRunAt,
	);
	expect(table.updateMany).toHaveBeenLastCalledWith({
		where: expect.objectContaining({ status: "running" }),
		data: expect.objectContaining({
			status: "unconfirmed",
			lastError: "retry_not_safe",
		}),
	});
});

it("bounds outstanding offers per account", async () => {
	const { store, table } = harness();
	table.count.mockResolvedValue(20);
	expect(
		await store.offer(
			did,
			target,
			data.recordKey,
			new PdsWriteRateLimitException(60),
			now,
		),
	).toBeNull();
	expect(table.upsert).not.toHaveBeenCalled();
});

it.each(["queued", "running", "unconfirmed"])(
	"allows a new offer after an expired %s intent",
	async (status) => {
		const { store, table } = harness(row(status));
		const error = new PdsWriteRateLimitException(60);
		expect(
			await store.offer(did, target, data.recordKey, error, now),
		).toBeNull();
		const expiredAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
		expect(
			await store.offer(did, target, data.recordKey, error, expiredAt),
		).not.toBeNull();
		expect(table.upsert).toHaveBeenCalledOnce();
	},
);

it("clears unconfirmed state only after the exact record is reconciled", async () => {
	const { store, table } = harness(row("unconfirmed"));
	const removeRecord = vi
		.fn()
		.mockRejectedValueOnce(new Error("PDS unavailable"))
		.mockResolvedValueOnce(undefined);
	await expect(
		store.removeUncertain(did, target, removeRecord),
	).rejects.toThrow("PDS unavailable");
	expect(table.deleteMany).not.toHaveBeenCalled();
	await store.removeUncertain(did, target, removeRecord);
	expect(removeRecord).toHaveBeenLastCalledWith(data.recordKey);
	expect(table.deleteMany).toHaveBeenCalledWith({
		where: expect.objectContaining({
			userDid: did,
			id: row("unconfirmed").id,
			status: "unconfirmed",
			updatedAt: now,
		}),
	});
});
