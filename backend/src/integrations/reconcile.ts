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
	// Members of an Opnshelf List without a saved position, such as titles TMDB
	// removed. They are read last, which says nothing about where they belong.
	unplaced?: string[];
	rkey?: string;
	cid?: string;
	problem?: string;
	// The identity is known, but membership could not be read authoritatively.
	unreadable?: boolean;
	// How many more members the provider counts for this List than it returned.
	// `value` then holds the returned ones, and the List stays unreadable until
	// the User accepts exactly this gap.
	missingItems?: number;
	// A provider record Opnshelf has no counterpart for, such as a Trakt
	// comment on a List. Its `problem` only matters if the record synced before.
	noCounterpart?: boolean;
	visibility?: "public" | "private";
	createdAt?: string;
};
export type Baseline = {
	linked: boolean;
	eligible: boolean;
	localBase: SyncRecord | null;
	remoteBase: SyncRecord | null;
	// Let the first two-way sync fill an empty List from the other side.
	fillEmpty?: boolean;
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

const listItems = (record: SyncRecord) =>
	record.unreadable ? null : listValue(record).items;

/** Whether replacing this List with the other one loses nothing the User entered. */
export function isBlankList(record: SyncRecord, other: SyncRecord): boolean {
	if (listItems(record)?.length !== 0) return false;
	if (record.kind !== "list") return true;
	const { description } = listValue(record);
	return !description || description === listValue(other).description;
}

/** The side to copy when a first two-way sync meets one empty List. */
function fillDirection(local: SyncRecord, remote: SyncRecord) {
	if (!isListRecord(local)) return null;
	const byRole = local.kind !== "list";
	if (
		(byRole
			? listItems(remote)?.length
			: listItems(remote) &&
				remote.missingItems &&
				local.title === remote.title) &&
		isBlankList(local, remote)
	)
		return "pull";
	// A remote that counts items it never returned is not proven empty.
	if (
		byRole &&
		!remote.missingItems &&
		listItems(local)?.length &&
		isBlankList(remote, local)
	)
		return "push";
	return null;
}

/**
 * Whether reading a short List as complete continues what already synced with the
 * same gap, without removing anything. Only removals need the User's acceptance.
 * Leave out `local` only where nothing is transferred on the answer alone.
 */
export function keepsSyncedGap(
	entry: {
		linked: boolean;
		eligible: boolean;
		localBase: unknown;
		remoteBase: unknown;
		pending: unknown;
	},
	record: SyncRecord,
	direction: Direction,
	local?: SyncRecord | null,
): boolean {
	if (!record.missingItems) return false;
	const readable = acceptMissingItems(record, record.missingItems);
	const intent = entry.pending as {
		direction?: string;
		source?: unknown;
	} | null;
	const source = intent?.direction === "pull" && readRecord(intent.source);
	if (source)
		return (
			source.missingItems === record.missingItems &&
			fingerprint(source) === fingerprint(readable)
		);
	const base = entry.linked ? readRecord(entry.remoteBase) : null;
	if (!base || base.missingItems !== record.missingItems) return false;
	const returned = new Set(listItems(readable)?.map(memberKey));
	const allReturned = (list: SyncRecord) =>
		Boolean(listItems(list)?.every((item) => returned.has(memberKey(item))));
	if (!allReturned(base)) return false;
	if (local === undefined) return true;
	// Deleting the remote List would also delete the items it never returned.
	if (!local) return direction === "inbound";
	// A two-way pull replaces the List, including items only Opnshelf has.
	return (
		direction !== "both" ||
		decide(
			{
				linked: entry.linked,
				eligible: entry.eligible,
				localBase: readRecord(entry.localBase),
				remoteBase: base,
			},
			local,
			readable,
			direction,
		) !== "pull" ||
		allReturned(local)
	);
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

/** Put members without a position back where the other service has them. */
export function placeMembers(record: SyncRecord, other: SyncRecord) {
	if (!record.unplaced?.length || other.unreadable) return record;
	const value = listValue(record);
	const unplaced = new Set(record.unplaced);
	const order = listValue(other).items.map(memberKey);
	const moving = new Map(
		value.items
			.filter((item) => unplaced.has(memberKey(item)))
			.map((item) => [memberKey(item), item]),
	);
	const items = value.items.filter(
		(item) =>
			!unplaced.has(memberKey(item)) || !order.includes(memberKey(item)),
	);
	for (const [rank, key] of order.entries()) {
		const item = moving.get(key);
		if (!item) continue;
		// After the nearest title before it that is still in this List.
		const before = order
			.slice(0, rank)
			.findLast((k) => items.some((i) => memberKey(i) === k));
		items.splice(
			before ? items.findIndex((i) => memberKey(i) === before) + 1 : 0,
			0,
			item,
		);
	}
	return { ...record, value: encodeList({ ...value, items }) };
}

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
		if (local && remote)
			return (base.fillEmpty && fillDirection(local, remote)) || "conflict";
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
