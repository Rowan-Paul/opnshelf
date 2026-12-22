import type { SyncRecord } from "./reconcile";
import { epochMs } from "../common/time";

type Entry = {
	kind: string;
	eligible: boolean;
	linked: boolean;
	pending: unknown;
	resolution: string | null;
	issue: string | null;
	localKey: string | null;
	remoteKey: string | null;
};

/** Reorder only straightforward new imports, leaving other queue slots intact. */
export function prioritizeRecentTraktWatches<T extends Entry>(
	entries: T[],
	remoteByKey: ReadonlyMap<string, SyncRecord>,
): void {
	const imports: { index: number; entry: T; watchedAt: number }[] = [];
	for (const [index, entry] of entries.entries()) {
		if (
			entry.kind !== "watch" ||
			!entry.eligible ||
			entry.linked ||
			entry.pending ||
			entry.resolution ||
			entry.issue ||
			entry.localKey ||
			!entry.remoteKey
		)
			continue;

		const remote = remoteByKey.get(entry.remoteKey);
		if (
			remote?.kind !== "watch" ||
			!remote.mediaId ||
			remote.problem ||
			remote.unreadable
		)
			continue;

		const time =
			typeof remote.value === "string" ? epochMs(remote.value) : Number.NaN;
		imports.push({
			index,
			entry,
			watchedAt: Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY,
		});
	}

	const sorted = [...imports].sort(
		(a, b) => b.watchedAt - a.watchedAt || a.index - b.index,
	);
	for (const [index, candidate] of imports.entries()) {
		entries[candidate.index] = sorted[index].entry;
	}
}
