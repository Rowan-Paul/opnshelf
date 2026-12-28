import type { BackgroundJob } from "../generated/client";
import {
	type ListAddRetryData,
	listAddRetryData,
} from "./list-add-retry-policy";
import type {
	ListAddRetryOutcome,
	ListAddRetryStore,
} from "./list-add-retry-store";

type RetryCoordinator = <T>(
	job: BackgroundJob,
	data: ListAddRetryData,
	work: (allowed: boolean) => Promise<T>,
) => Promise<T>;

type Attempt = (
	job: BackgroundJob,
	data: ListAddRetryData,
) => Promise<"saved" | "cancelled">;

type Queue = Pick<ListAddRetryStore, "due" | "claim" | "settle">;

/**
 * The caller enters the same content lock as an interactive add/remove before
 * claiming. A busy lock leaves the queued job untouched. Once claimed, an
 * interruption is ambiguous; only an explicit PDS quota rejection reschedules.
 */
export async function processDueListAdd(
	queue: Queue,
	coordinate: RetryCoordinator,
	attempt: Attempt,
	finished?: (did: string, outcome: ListAddRetryOutcome) => void,
) {
	const job = await queue.due();
	if (!job) return;
	const state = listAddRetryData.safeParse(job.data);
	if (!state.success) {
		await queue.claim(job);
		return;
	}
	await coordinate(job, state.data, async (allowed) => {
		const data = await queue.claim(job);
		if (!data) return;
		if (!allowed) {
			await queue.settle(job, data, { kind: "cancelled" });
			finished?.(job.userDid, "cancelled");
			return;
		}
		let outcome:
			| { kind: "saved" | "cancelled" }
			| { kind: "failed"; error: unknown };
		try {
			outcome = { kind: await attempt(job, data) };
		} catch (error) {
			outcome = { kind: "failed", error };
		}
		const settled = await queue.settle(job, data, outcome);
		if (settled) finished?.(job.userDid, settled);
	});
}
