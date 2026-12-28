import { createHash } from "node:crypto";
import { contentValue } from "./content-value";
import { encodeList, listValue, memberKey } from "./list-value";
import { epochMs } from "../common/time";

/** Pure reconciliation policy. Transport IDs and last successful values survive disconnects. */
export type Direction = "inbound" | "outbound" | "both";
export type MediaType = "movie" | "show" | "season" | "episode" | "list";
export type SyncRecord = {
	key: string;
	kind:
		| "watch"
		| "rating"
		| "list"
		| "watchlist"
		| "favorites"
		| "note"
		| "library"
		| "review";
	mediaType: MediaType;
	mediaId: string | null;
	season: number;
	episode: number;
	title: string;
	value: string | number | null;
	// The provider's own record and parent-title identifiers, when it has them.
	remoteId?: number;
	remoteParentId?: number;
	// The provider's TMDB ID that the User's own match replaces, because TMDB has no such title.
	replacesMediaId?: string;
	// A Watch whose source has a date but no time, stored as noon in the owner's timezone.
	dateOnly?: boolean;
	// An unsupported episode whose provider has not supplied its coordinates.
	coordinatesUnknown?: boolean;
	// A Watch from a provider that never stores Watch dates, such as Popfeed episodes.
	undated?: boolean;
	// A List whose provider keeps no member order, such as Popfeed.
	unordered?: boolean;
	rkey?: string;
	cid?: string;
	problem?: string;
	// The identity is known, but membership could not be read authoritatively.
	unreadable?: boolean;
	// How many more members the provider counts for this List than it returned.
	// `value` then holds the returned ones, and the List stays unreadable until
	// the User accepts exactly this gap.
	missingItems?: number;
	visibility?: "public" | "private";
	createdAt?: string;
};
export type Baseline = {
	linked: boolean;
	eligible: boolean;
	localBase: SyncRecord | null;
	remoteBase: SyncRecord | null;
};
export type Decision = "none" | "push" | "pull" | "conflict";

export function isListRecord(record: { kind: string }): boolean {
	return (
		record.kind === "list" ||
		record.kind === "watchlist" ||
		record.kind === "favorites"
	);
}

/** Identify what the provider returned for a List, so a review covers only that. */
export function listVersion(record: SyncRecord): string {
	return createHash("sha256")
		.update(JSON.stringify([fingerprint(record), record.missingItems ?? 0]))
		.digest("hex");
}

/** Identify the Opnshelf version of an item, so a choice covers only what the User saw. */
export function shownVersion(record: SyncRecord | null): string {
	// The title of a Review is the User's own, and no part of its fingerprint.
	return createHash("sha256")
		.update(JSON.stringify([fingerprint(record), record?.title]))
		.digest("hex");
}

/**
 * Identify the provider's version of an item in the same way. It leaves out the
 * TMDB match, which Opnshelf adds, and the order of Lists that have none.
 */
export function shownRemoteVersion(record: SyncRecord | null): string {
	return createHash("sha256")
		.update(
			JSON.stringify(
				record && [
					record.unordered && !record.unreadable
						? sortedList(record)
						: record.value,
					record.visibility,
				],
			),
		)
		.digest("hex");
}

/** Read a List as complete when the User accepted exactly the gap it reports. */
export function acceptMissingItems(
	record: SyncRecord,
	accepted: number | null | undefined,
): SyncRecord {
	if (!record.missingItems || record.missingItems !== accepted) return record;
	const { unreadable: _unreadable, problem: _problem, ...readable } = record;
	return readable;
}

export function mediaKey(record: SyncRecord): string {
	if (record.kind === "library")
		return `library:${record.mediaType}:${record.mediaId}:${record.season}:${record.episode}:${contentValue(record).format}`;
	if (isListRecord(record)) return record.kind;
	return `${record.kind}:${record.mediaType}:${record.mediaId}:${record.season}:${record.episode}`;
}

export function fingerprint(record: SyncRecord | null): string {
	return record
		? JSON.stringify([mediaKey(record), record.value, record.visibility])
		: "missing";
}

export function minute(value: SyncRecord["value"]): number | null {
	return typeof value === "string" ? Math.floor(epochMs(value) / 60_000) : null;
}

// Noon ± 12 hours covers the owner's whole calendar day for a date-only Watch.
const DATE_ONLY_MINUTES = 12 * 60;
const watchDistance = (a: SyncRecord, b: SyncRecord) =>
	Math.abs((minute(a.value) ?? 0) - (minute(b.value) ?? 0));
const sameViewing = (a: SyncRecord, b: SyncRecord) =>
	a.dateOnly || b.dateOnly
		? watchDistance(a, b) < DATE_ONLY_MINUTES
		: minute(a.value) === minute(b.value);

const sortedList = (record: SyncRecord) => {
	const value = listValue(record);
	return encodeList({
		...value,
		items: [...value.items].sort((x, y) =>
			memberKey(x).localeCompare(memberKey(y)),
		),
	});
};

export function equivalent(
	a: SyncRecord | null,
	b: SyncRecord | null,
): boolean {
	if (!a || !b) return a === b;
	if (a.unreadable || b.unreadable) return false;
	if (mediaKey(a) !== mediaKey(b)) return false;
	if (isListRecord(a) && (a.unordered || b.unordered))
		return sortedList(a) === sortedList(b);
	if (a.kind !== "watch") return a.value === b.value;
	if (a.undated || b.undated) return true;
	if (a.value === null || b.value === null) return a.value === b.value;
	return sameViewing(a, b);
}

export function decide(
	base: Baseline,
	local: SyncRecord | null,
	remote: SyncRecord | null,
	direction: Direction,
	resolution?: string | null,
): Decision {
	const localChanged = fingerprint(local) !== fingerprint(base.localBase);
	const remoteChanged = fingerprint(remote) !== fingerprint(base.remoteBase);
	if (!base.eligible && !localChanged && !remoteChanged) return "none";
	if (resolution === "opnshelf") return "push";
	// Choices saved before ADR 0051 named the remote side "trakt".
	if (resolution === "remote" || resolution === "trakt") return "pull";
	if (equivalent(local, remote)) return "none";
	if (base.linked && !localChanged && !remoteChanged) return "none";
	// Initial absence is not a deletion. One-way sync never erases unrelated data.
	if (direction === "inbound") return remote || base.linked ? "pull" : "none";
	if (direction === "outbound") return local || base.linked ? "push" : "none";
	if (!base.linked) {
		if (local && remote) return "conflict";
		return local ? "push" : remote ? "pull" : "none";
	}
	if (localChanged && remoteChanged) return "conflict";
	if (localChanged) return "push";
	if (remoteChanged) return "pull";
	return "none";
}

/** Never claim an ambiguous or undated pair is the same viewing. */
export function candidates(
	record: SyncRecord,
	others: SyncRecord[],
): SyncRecord[] {
	return others.filter(
		(other) =>
			mediaKey(record) === mediaKey(other) &&
			(!isListRecord(record) ||
				record.kind !== "list" ||
				record.title === other.title) &&
			(record.kind !== "review" || record.value === other.value) &&
			(record.kind !== "watch" ||
				record.value === null ||
				other.value === null ||
				(record.dateOnly || other.dateOnly
					? watchDistance(record, other) < DATE_ONLY_MINUTES
					: watchDistance(record, other) <= 5)),
	);
}

export function readRecord(value: unknown): SyncRecord | null {
	if (!value || typeof value !== "object") return null;
	const v = value as Partial<SyncRecord>;
	if (
		typeof v.key !== "string" ||
		![
			"watch",
			"rating",
			"list",
			"watchlist",
			"favorites",
			"note",
			"library",
			"review",
		].includes(v.kind ?? "") ||
		!["movie", "show", "season", "episode", "list"].includes(
			v.mediaType ?? "",
		) ||
		!(v.mediaId === null || typeof v.mediaId === "string") ||
		typeof v.season !== "number" ||
		typeof v.episode !== "number" ||
		typeof v.title !== "string"
	)
		return null;
	// State saved before ADR 0051 stored Trakt identifiers under Trakt names.
	const { traktId, traktParentId, ...record } = v as Partial<SyncRecord> & {
		traktId?: number;
		traktParentId?: number;
	};
	if (traktId === undefined && traktParentId === undefined)
		return v as SyncRecord;
	return {
		...record,
		remoteId: record.remoteId ?? traktId,
		remoteParentId: record.remoteParentId ?? traktParentId,
	} as SyncRecord;
}
