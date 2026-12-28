import { expect, it, vi } from "vitest";
import type { BackgroundJob } from "../generated/client";
import { processDueListAdd } from "./list-add-retry-worker";

const data = {
	listRkey: "public-list",
	mediaType: "movie",
	mediaId: "128",
	recordKey: "3kjlgnsp4dx2w",
	offerToken: "0ca1c06f-a9f9-4ce8-92c7-aa9aa390768c",
	attempts: 0,
} as const;
const now = new Date("2026-12-06T20:00:00.000Z");
const job: BackgroundJob = {
	id: "job",
	userDid: "did:plc:owner",
	type: "list_add_retry",
	status: "queued",
	data,
	nextRunAt: now,
	createdAt: now,
	updatedAt: now,
	startedAt: null,
	completedAt: null,
	lastError: null,
};
function fixture() {
	return {
		due: vi.fn().mockResolvedValue(job),
		claim: vi.fn().mockResolvedValue(data),
		settle: vi.fn(),
	};
}

it("claims and writes under the content lock using the stored record key", async () => {
	const queue = fixture();
	let locked = false;
	queue.claim.mockImplementation(async () => {
		expect(locked).toBe(true);
		return data;
	});
	await processDueListAdd(
		queue,
		async (_job, _data, work) => {
			locked = true;
			try {
				return await work(true);
			} finally {
				locked = false;
			}
		},
		async (claimed, intent) => {
			expect(locked).toBe(true);
			expect(claimed.userDid).toBe("did:plc:owner");
			expect(intent.recordKey).toBe(data.recordKey);
			return "saved";
		},
	);
	expect(queue.settle).toHaveBeenCalledWith(job, data, { kind: "saved" });
});

it("does not write if the job was cancelled or the destination is no longer public", async () => {
	const queue = fixture();
	const attempt = vi.fn();
	queue.claim.mockResolvedValueOnce(null);
	await processDueListAdd(
		queue,
		async (_job, _data, work) => work(true),
		attempt,
	);
	expect(attempt).not.toHaveBeenCalled();
	expect(queue.settle).not.toHaveBeenCalled();
	await processDueListAdd(
		queue,
		async (_job, _data, work) => work(false),
		attempt,
	);
	expect(attempt).not.toHaveBeenCalled();
	expect(queue.settle).toHaveBeenCalledWith(job, data, { kind: "cancelled" });
});

it("hands a dropped connection to the state machine without a second write", async () => {
	const queue = fixture();
	const error = new Error("UND_ERR_SOCKET error");
	const attempt = vi.fn().mockRejectedValue(error);
	await processDueListAdd(
		queue,
		async (_job, _data, work) => work(true),
		attempt,
	);
	expect(attempt).toHaveBeenCalledOnce();
	expect(queue.settle).toHaveBeenCalledWith(job, data, {
		kind: "failed",
		error,
	});
});

it("reports how a queued add ended, not an attempt that will run again", async () => {
	const queue = fixture();
	const finished = vi.fn();
	const run = (allowed: boolean) =>
		processDueListAdd(
			queue,
			async (_job, _data, work) => work(allowed),
			async () => "saved",
			finished,
		);
	queue.settle.mockResolvedValueOnce(null).mockResolvedValueOnce("saved");
	await run(true);
	expect(finished).not.toHaveBeenCalled();
	await run(true);
	await run(false);
	expect(finished.mock.calls).toEqual([
		["did:plc:owner", "saved"],
		["did:plc:owner", "cancelled"],
	]);
});
