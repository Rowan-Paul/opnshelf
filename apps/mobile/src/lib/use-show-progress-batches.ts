import { useState } from "react";
import { SHOW_PROGRESS_BATCH_SIZE } from "@/lib/use-show-progress";

type Batches = ReadonlyMap<string, readonly string[]>;

/** Puts every visible show in a batch, topped up with the shows after it. */
function assignBatches(
	batches: Batches,
	showIds: readonly string[],
	visibleCount: number,
): Batches {
	const waiting = new Set(
		showIds.slice(0, visibleCount).filter((id) => !batches.has(id)),
	);
	if (waiting.size === 0) return batches;

	const next = new Map(batches);
	const unassigned = [...new Set(showIds)].filter((id) => !batches.has(id));
	for (let start = 0; waiting.size > 0; start += SHOW_PROGRESS_BATCH_SIZE) {
		const batch = unassigned.slice(start, start + SHOW_PROGRESS_BATCH_SIZE);
		for (const id of batch) {
			next.set(id, batch);
			waiting.delete(id);
		}
	}
	return next;
}

/**
 * Splits a long show list into progress batches that never change once made, so
 * showing more items, searching or sorting reuses the progress already loaded.
 * Chunking the visible shows instead would give every change a new query key.
 *
 * `showIds` is the whole list in display order, of which the first
 * `visibleCount` are on screen. Give each card's `ShowProgressScope` the batch
 * its show maps to; cards with the same batch share one request.
 */
export function useShowProgressBatches(
	showIds: readonly string[],
	visibleCount: number,
): Batches {
	const [batches, setBatches] = useState<Batches>(() =>
		assignBatches(new Map(), showIds, visibleCount),
	);
	const next = assignBatches(batches, showIds, visibleCount);
	if (next !== batches) setBatches(next);
	return next;
}
