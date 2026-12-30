import {
	isSyncRateLimitError,
	cancelSyncRateLimitWarnings,
	SYNC_RATE_LIMIT_ERROR,
} from "../notifications/sync-error-notification";
import { integrationRateLimitScope } from "./integration-rate-limiter";
import {
	captureProductEvent,
	isProductAnalyticsEnabled,
} from "../analytics/capture";
import { TID } from "@atproto/common";
import {
	BadRequestException,
	ConflictException,
	HttpException,
	Logger,
	NotFoundException,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { coded } from "../common/error-codes";
import { getPaginationMeta } from "../common/pagination";
import type { BackendEnv } from "../config/env.schema";
import {
	Prisma,
	type IntegrationConnection,
	type IntegrationEntry,
} from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import {
	WatchAccountBusyError,
	type AccountLockMode,
	type WatchAccountLock,
	type WithAccountWrite,
} from "../privacy/watch-account-lock";
import { watchOperation } from "../privacy/watch-operation";
import { TmdbNotFoundError } from "../tmdb/tmdb-http";
import {
	SYNC_RECORD_TYPES,
	type IntegrationCapabilities,
	type IntegrationRemote,
	type SyncRecordTypes,
} from "./adapter";
import {
	contentValue,
	isContentRecord,
	validateContent,
} from "./content-value";
import {
	IntegrationError,
	IntegrationUnavailable,
	integrationFailure,
	isSyncBusy,
	SyncSnapshotChanged,
	syncBusy,
} from "./integration-error";
import {
	encodeList,
	listValue,
	memberKey,
	validateList,
	type ListMember,
	type ListValue,
} from "./list-value";
import { type ConnectionState, IdleRuns, REMOTE_READ_MS } from "./idle-runs";
import type { LocalSyncRecords } from "./local-records.service";
import { INTEGRATION_PROVIDERS, type IntegrationProviderId } from "./providers";
import { prioritizeRecentTraktWatches } from "./recent-trakt-watches";
import {
	acceptMissingItems,
	candidates,
	decide,
	equivalent,
	placeMembers,
	fingerprint,
	isBlankList,
	keepsSyncedGap,
	isListRecord,
	listVersion,
	mediaKey,
	readRecord,
	shownRemoteVersion,
	shownVersion,
	type Direction,
	type SyncRecord,
} from "./reconcile";
import { runInBackground } from "../tmdb/tmdb-pacer";
import {
	dbDateFromMs,
	dbDateFromNow,
	dbNow,
	epochMs,
	nowMs,
} from "../common/time";

export type IntegrationSettings = SyncRecordTypes & {
	direction: Direction;
	watches: boolean;
	ratings: boolean;
	historyScope: "all" | "future";
	publicationConsent: boolean;
	listPublicationConsent?: boolean;
	contentPublicationConsent?: boolean;
};
/** One part of Needs attention. Every item is in exactly one. */
export type IntegrationIssueGroup =
	| "watchDates"
	| "ratings"
	| "lists"
	| "other";
export type IntegrationIssuesQuery = {
	view?: "attention" | "ignored";
	group?: IntegrationIssueGroup;
	/** Answer with the page that holds this item now, or `page` when it is gone. */
	itemId?: string;
	page?: number;
	pageSize?: number;
};
/** "remote" keeps the provider's version; "opnshelf" keeps the Opnshelf version. */
export type IntegrationResolve = {
	action:
		| "remote"
		| "opnshelf"
		| "ignore"
		| "undo"
		| "retry"
		| "link"
		| "match"
		| "separate"
		| "acceptMissing";
	candidateKey?: string;
	mediaId?: string;
	allRatings?: boolean;
	applyToAll?: boolean;
	/** How many items the User was told a choice for several items covers. */
	expectedCount?: number;
	/** The Watch date or Rating conflicts the User saw listed, as listIssues named them. */
	selection?: string;
	confirmedRemoteMissing?: boolean;
	/** The List the User reviewed, so a changed List is not accepted unseen. */
	listVersion?: string;
	/** The Opnshelf version the User saw, so a choice never applies to another one. */
	opnshelfVersion?: string;
	/** The provider's version the User saw, for the same reason. */
	remoteVersion?: string;
};

const WATCH_DATE_CONFLICT = "Choose which watch date to keep.";
const RATING_CONFLICT =
	"Both services have different Ratings. Choose which to use.";
// The conflicts that one choice can settle together. Needs attention counts and
// filters with the same conditions, so it never promises more than a choice does.
const BULK_CONFLICTS = {
	watchDates: {
		kind: "watch",
		linked: true,
		localKey: { not: null },
		remoteKey: { not: null },
		issue: WATCH_DATE_CONFLICT,
		pending: { equals: Prisma.DbNull },
		resolution: null,
	},
	ratings: { kind: "rating", issue: RATING_CONFLICT },
} satisfies Record<string, Prisma.IntegrationEntryWhereInput>;
const LIST_ISSUES = {
	kind: { in: ["list", "watchlist", "favorites"] },
} satisfies Prisma.IntegrationEntryWhereInput;
const ISSUE_GROUPS: Record<
	IntegrationIssueGroup,
	Prisma.IntegrationEntryWhereInput
> = {
	...BULK_CONFLICTS,
	lists: LIST_ISSUES,
	other: {
		NOT: [BULK_CONFLICTS.watchDates, BULK_CONFLICTS.ratings, LIST_ISSUES],
	},
};

// A run that changed nothing checks again after IDLE_RUN_MS. While a backlog
// is draining, or right after a transfer, the next batch follows quickly.
// Every run holds the connection lease, which User actions also need.
const BUSY_RUN_MS = 5_000;
const IDLE_RUN_MS = 2 * 60_000;
export const TITLE_NOT_FOUND =
	"TMDB doesn’t have the title linked to this item. Find the matching title.";
const CONFIRM_SAME_WATCH =
	"Confirm whether these Watches are the same viewing.";
// A failed transfer keeps its pending intent so Sync can finish it later.
// Retrying it on every run forced a full remote read under the lease every
// few seconds; Retry in Needs attention clears the issue and skips this wait.
const FAILED_TRANSFER_RETRY_MS = 5 * 60_000;
/**
 * Start of the failure episode a new failure belongs to. Every recovery path
 * clears lastError, so a failure after a healthy state starts a new episode.
 */
export const failingSince = (
	c: Pick<IntegrationConnection, "status" | "lastError" | "failingSince">,
) =>
	c.lastError || c.status === "reconnect"
		? (c.failingSince ?? dbNow())
		: dbNow();

const coolingDown = (
	entry: Pick<
		IntegrationEntry,
		"issue" | "resolution" | "pending" | "updatedAt"
	>,
) =>
	Boolean(
		entry.issue &&
			!entry.resolution &&
			entry.pending &&
			entry.updatedAt.getTime() > nowMs() - FAILED_TRANSFER_RETRY_MS,
	);

// A matched pull also owns the Watch it may have written under the rejected ID.
const pendingTitles = (entry: Pick<IntegrationEntry, "pending">) => {
	const desired = readRecord(
		(entry.pending as { desired?: unknown } | null)?.desired,
	);
	if (!desired) return [];
	return desired.replacesMediaId
		? [desired, { ...desired, mediaId: desired.replacesMediaId }]
		: [desired];
};

class SyncAccountUnavailable extends IntegrationError {}

const SOURCE_CHANGED =
	"The source changed during an interrupted transfer. Choose which version to keep.";
const LIST_CONFLICT =
	"Both services changed this List. Choose which version to keep; choosing a missing version deletes the other.";
// Every issue about a List that a provider returned short contains this.
const LIST_GAP = "returned an incomplete List";
// Saved before 2026-12-29, when only Trakt comments of 200 words or more synced as Reviews.
const SHORT_REVIEW_ISSUES = [
	"This is a short Trakt comment, not a Review.",
	"Trakt classifies Reviews at 200 words.",
];
const heldForLength = (entry: { kind: string; issue: string | null }) =>
	entry.kind === "review" &&
	SHORT_REVIEW_ISSUES.some((issue) => entry.issue?.startsWith(issue));
// The index trailed the repository when the User chose. Show the repository's
// version for this issue, so the next choice is about what Sync really changes.
export const LOCAL_CHANGED =
	"This item in Opnshelf differs from what was shown here. Check both versions, then choose again.";
// Separates a choice from the Opnshelf and provider versions the User saw, until
// the next run has compared them with what is really there.
const UNCHECKED = "@";
// Older clients may not say which Watch or Rating they showed, and a choice for
// all Ratings is about a service, whatever Rating it holds.
const NOT_COMPARED = "-";
// One choice for many Ratings: each conflict had a Rating on both sides.
const BOTH_PRESENT = "both";
const json = (v: SyncRecord | null) =>
	v === null ? Prisma.DbNull : (v as unknown as Prisma.InputJsonValue);
export const records = (v: unknown): SyncRecord[] =>
	Array.isArray(v)
		? v.map(readRecord).filter((r): r is SyncRecord => r !== null)
		: [];
const localVersion = (record: SyncRecord) =>
	JSON.stringify([fingerprint(record), record.cid, record.problem]);
const sameLocalSnapshot = (before: SyncRecord[], after: SyncRecord[]) => {
	const expected = new Map(
		before.map((record) => [record.key, localVersion(record)]),
	);
	return (
		before.length === after.length &&
		after.every((record) => expected.get(record.key) === localVersion(record))
	);
};
// An absent remote record is not proof that a non-idempotent POST failed.
const unconfirmedCreate = (
	entry: Pick<IntegrationEntry, "kind" | "pending" | "remoteKey">,
) => {
	const pending = entry.pending as {
		direction?: string;
		previous?: unknown;
	} | null;
	return Boolean(
		["list", "note", "review"].includes(entry.kind) &&
			pending?.direction === "push" &&
			!entry.remoteKey &&
			!pending.previous,
	);
};
// The titles themselves are in the List comparison.
const listSummary = (r: SyncRecord) => {
	const { items, description } = listValue(r);
	return [
		r.title,
		`${items.length} ${items.length === 1 ? "title" : "titles"}`,
		r.visibility ?? "private",
		description,
	]
		.filter(Boolean)
		.join(" · ");
};
// Clients from before the List comparison show only this, so it names every item.
const listContents = (r: SyncRecord) => {
	const { items, description } = listValue(r);
	return `${r.title} · ${items.length} items · ${r.visibility ?? "private"} · ${description} · ${items
		.map(
			(i) =>
				`${i.mediaType} ${i.mediaId ?? "unmatched"}${i.season ? ` S${i.season}` : ""}${i.episode ? ` E${i.episode}` : ""}${i.notes ? ` (${i.notes})` : ""}`,
		)
		.join(", ")}`;
};
const display = (r: SyncRecord | null, name: string) =>
	r
		? {
				key: r.key,
				kind: r.kind,
				mediaType: r.mediaType,
				mediaId: r.mediaId,
				title: r.title,
				season: r.season,
				episode: r.episode,
				coordinatesUnknown: r.coordinatesUnknown,
				displayValue: r.unreadable
					? `${name} could not return the complete List. Its contents are preserved.`
					: isContentRecord(r)
						? r.kind === "library"
							? `${({ digital: "Digital", bluray: "Blu-ray", bluray4k: "4K Blu-ray", dvd: "DVD" } as Record<string, string>)[contentValue(r).format] ?? "Unknown format"}${contentValue(r).boxSet ? ` · ${contentValue(r).boxSet}` : ""}${contentValue(r).notes ? ` · ${contentValue(r).notes}` : ""}`
							: `${contentValue(r).spoiler ? "Contains spoilers · " : ""}${contentValue(r).content}`
						: isListRecord(r)
							? listContents(r)
							: r.value === null
								? "No date"
								: String(r.value),
				...(isListRecord(r) && !r.unreadable
					? { summary: listSummary(r) }
					: {}),
			}
		: undefined;
// A saved match fills a missing TMDB ID, or replaces the exact ID TMDB rejected.
// Any other ID from the provider is newer than the match and wins.
const withMatch = (r: SyncRecord, match: SyncRecord | null | undefined) =>
	match?.mediaId && (!r.mediaId || r.mediaId === match.replacesMediaId)
		? {
				...r,
				mediaId: match.mediaId,
				...(match.replacesMediaId
					? { replacesMediaId: match.replacesMediaId }
					: {}),
			}
		: r;
// Name the chosen title in an interrupted pull that still names the rejected one.
// The intent stays in place, so the Watch it may have left behind keeps its owner.
const matchPending = (pending: unknown, match: SyncRecord) => {
	const intent = pending as {
		direction?: string;
		desired?: unknown;
		source?: unknown;
	} | null;
	const desired = readRecord(intent?.desired);
	if (intent?.direction !== "pull" || !desired) return null;
	const source = readRecord(intent.source);
	// An earlier match may be what TMDB rejected, so replace whatever ID is there.
	const { mediaId, replacesMediaId } = match;
	return {
		...intent,
		desired: { ...desired, mediaId, replacesMediaId },
		...(source ? { source: { ...source, mediaId, replacesMediaId } } : {}),
	};
};
// Reuse a TMDB match the User chose for one remote record on every record of that title.
const applyMappings = (
	remote: SyncRecord[],
	entries: Pick<IntegrationEntry, "remoteBase">[],
	mappingKey: (record: SyncRecord) => string | null,
) => {
	let saved: Map<string, SyncRecord> | undefined;
	let replacements: Map<string, SyncRecord> | undefined;
	// The provider may have had several rejected IDs for one title.
	const replacementKey = (key: string, rejected: string) =>
		`${key}|${rejected}`;
	const own = new Map<string, SyncRecord>();
	return remote.map((r) => {
		if (isListRecord(r)) return r;
		const key = mappingKey(r);
		if (key === null) return r;
		if (!saved || !replacements) {
			saved = new Map();
			replacements = new Map();
			for (const entry of entries) {
				const record = readRecord(entry.remoteBase);
				if (!record?.mediaId || isListRecord(record)) continue;
				if (record.replacesMediaId) own.set(record.key, record);
				const mappedKey = mappingKey(record);
				// Preserve the first saved mapping when several records share a title.
				if (mappedKey === null) continue;
				if (!saved.has(mappedKey)) saved.set(mappedKey, record);
				if (!record.replacesMediaId) continue;
				const replaced = replacementKey(mappedKey, record.replacesMediaId);
				if (!replacements.has(replaced)) replacements.set(replaced, record);
			}
		}
		if (!r.mediaId) return withMatch(r, saved.get(key));
		// A record's own match goes before one made for another record of the title.
		const chosen = own.get(r.key);
		return withMatch(
			r,
			chosen?.replacesMediaId === r.mediaId
				? chosen
				: replacements.get(replacementKey(key, r.mediaId)),
		);
	});
};
// Treat each List whose reported gap the User accepted as completely read.
const applyAcceptedGaps = (
	remote: SyncRecord[],
	entries: Pick<
		IntegrationEntry,
		| "remoteKey"
		| "acceptedMissingItems"
		| "acceptedListVersion"
		| "linked"
		| "eligible"
		| "localKey"
		| "localBase"
		| "remoteBase"
		| "pending"
	>[],
	direction: string,
	localByKey?: ReadonlyMap<string, SyncRecord>,
) => {
	if (!remote.some((r) => r.missingItems)) return remote;
	const byRemoteKey = new Map(
		entries.flatMap((e) => (e.remoteKey ? [[e.remoteKey, e] as const] : [])),
	);
	return remote.map((r) => {
		const entry = byRemoteKey.get(r.key);
		if (
			entry &&
			keepsSyncedGap(
				entry,
				r,
				direction as Direction,
				localByKey && (localByKey.get(entry.localKey ?? "") ?? null),
			)
		)
			return acceptMissingItems(r, r.missingItems);
		// The User reviewed the removals of one version. Until it synced, another
		// version with the same gap could remove other titles.
		if (
			!entry ||
			(entry.acceptedListVersion &&
				entry.acceptedListVersion !== listVersion(r))
		)
			return r;
		return acceptMissingItems(r, entry.acceptedMissingItems);
	});
};
// A short List that never synced has nothing to remove while Opnshelf has no such
// List, or an empty one. Import what the provider returned without asking.
const applyFirstImports = (
	c: Pick<IntegrationConnection, "direction" | "historyScope" | "initialised">,
	remote: SyncRecord[],
	entries: IntegrationEntry[],
	local: SyncRecord[],
) => {
	if (
		c.direction === "outbound" ||
		!remote.some((r) => r.unreadable && r.missingItems)
	)
		return remote;
	const byRemoteKey = new Map(entries.map((e) => [e.remoteKey, e]));
	const byLocalKey = new Map(entries.map((e) => [e.localKey, e]));
	const unpaired = remote.filter((r) => !byRemoteKey.get(r.key)?.localKey);
	return remote.map((r) => {
		if (!r.unreadable || !r.missingItems) return r;
		const entry = byRemoteKey.get(r.key);
		if (entry?.linked || entry?.pending) return r;
		if (!(entry?.eligible ?? (c.initialised || c.historyScope === "all")))
			return r;
		const readable = acceptMissingItems(r, r.missingItems);
		if (entry?.localKey) {
			const l = local.find((v) => v.key === entry.localKey);
			// A List deleted or renamed since it was held is the User's to settle.
			return l && candidates(r, [l]).length && isBlankList(l, readable)
				? readable
				: r;
		}
		const same = candidates(r, local).filter(
			(l) => !byLocalKey.get(l.key)?.remoteKey,
		);
		if (!same.length) {
			// A List deleted or renamed while it was held apart is still its match.
			const held = entries.some((e) => {
				const base =
					e.localKey && !e.remoteKey && !e.linked && readRecord(e.localBase);
				return base && candidates(r, [base]).length > 0;
			});
			return held ? r : readable;
		}
		const [l] = same;
		const owner = byLocalKey.get(l.key);
		return same.length === 1 &&
			isBlankList(l, readable) &&
			!owner?.pending &&
			(r.kind !== "list" || !owner?.ignored) &&
			candidates(l, unpaired).length === 1
			? readable
			: r;
	});
};
// Read the same short version as earlier in this run, so only a real change replans.
const keepAcceptedGaps = (current: SyncRecord[], before: SyncRecord[]) => {
	const accepted = new Map(
		before.flatMap((r) =>
			r.missingItems && !r.unreadable ? [[r.key, listVersion(r)] as const] : [],
		),
	);
	return current.map((r) =>
		r.unreadable && accepted.get(r.key) === listVersion(r)
			? acceptMissingItems(r, r.missingItems)
			: r,
	);
};
/** The Opnshelf List members that the next pull removes once the gap is accepted. */
const removedByAccepting = (
	entry: IntegrationEntry,
	l: SyncRecord | null,
	r: SyncRecord,
	direction: Direction,
) => {
	const remote = acceptMissingItems(r, r.missingItems);
	const base = {
		linked: entry.linked,
		eligible: entry.eligible,
		localBase: readRecord(entry.localBase),
		remoteBase: readRecord(entry.remoteBase),
	};
	if (!l) return [];
	if (entry.pending) {
		// An interrupted pull resumes as planned if its source is still the same.
		const intent = entry.pending as {
			direction?: string;
			desired?: unknown;
			source?: unknown;
		};
		const desired = readRecord(intent.desired);
		const source =
			intent.source === undefined ? desired : readRecord(intent.source);
		if (
			intent.direction !== "pull" ||
			direction === "outbound" ||
			!desired ||
			fingerprint(source) !== fingerprint(remote)
		)
			return [];
		const planned = new Set(listValue(desired).items.map(memberKey));
		return listValue(l).items.filter((item) => !planned.has(memberKey(item)));
	}
	if (!entry.linked || decide(base, l, remote, direction) !== "pull") return [];
	const kept = new Set(listValue(remote).items.map(memberKey));
	// One-way sync only removes what it synchronized before.
	const synced =
		direction !== "both" && base.remoteBase?.value
			? new Set(listValue(base.remoteBase).items.map(memberKey))
			: null;
	return listValue(l).items.filter(
		(item) =>
			!kept.has(memberKey(item)) && (!synced || synced.has(memberKey(item))),
	);
};
/** Members of a List that one-way sync never synchronized, so a transfer keeps them. */
const unrelatedMembers = (
	entry: Pick<IntegrationEntry, "linked" | "localBase" | "remoteBase">,
	source: SyncRecord,
	destination: SyncRecord,
	direction: "push" | "pull",
) => {
	const baseline = readRecord(
		direction === "push" ? entry.localBase : entry.remoteBase,
	);
	const linkedMembers =
		entry.linked && baseline
			? new Set(listValue(baseline).items.map(memberKey))
			: new Set<string>();
	const sourceMembers = new Set(listValue(source).items.map(memberKey));
	return listValue(destination).items.filter(
		(i) => !sourceMembers.has(memberKey(i)) && !linkedMembers.has(memberKey(i)),
	);
};
/** What differs between both versions of a List, and what either choice removes. */
const compareLists = (
	entry: IntegrationEntry,
	l: SyncRecord | null,
	r: SyncRecord | null,
	direction: Direction,
) => {
	const either = l ?? r;
	if (!either || !isListRecord(either) || l?.unreadable || r?.unreadable)
		return null;
	const local = l ? listValue(l) : null;
	const remote = r ? listValue(r) : null;
	const localItems = local?.items ?? [];
	const remoteItems = remote?.items ?? [];
	const localKeys = new Set(localItems.map(memberKey));
	const remoteByKey = new Map(remoteItems.map((i) => [memberKey(i), i]));
	const shared = localItems.filter((i) => remoteByKey.has(memberKey(i)));
	const removed = (source: SyncRecord | null, target: SyncRecord | null) => {
		if (!target) return [];
		if (!source) return listValue(target).items;
		const kept = new Set(
			[
				...listValue(source).items,
				...(direction === "both"
					? []
					: unrelatedMembers(
							entry,
							source,
							target,
							source === l ? "push" : "pull",
						)),
			].map(memberKey),
		);
		return listValue(target).items.filter((i) => !kept.has(memberKey(i)));
	};
	const changes: ("name" | "description" | "notes" | "order")[] = [];
	if (local && remote) {
		// The watchlist and Favorites pair by role; their text stays local.
		if (either.kind === "list") {
			if (local.name !== remote.name) changes.push("name");
			if (local.description !== remote.description) changes.push("description");
		}
		if (shared.some((i) => remoteByKey.get(memberKey(i))?.notes !== i.notes))
			changes.push("notes");
		const remoteOrder = remoteItems
			.map(memberKey)
			.filter((key) => localKeys.has(key));
		if (
			!l?.unordered &&
			!r?.unordered &&
			shared.some((i, index) => memberKey(i) !== remoteOrder[index])
		)
			changes.push("order");
	}
	const noted = new Set(
		shared
			.filter((i) => remoteByKey.get(memberKey(i))?.notes !== i.notes)
			.map(memberKey),
	);
	// Only what differs, so the User can see what a choice replaces.
	const details = (list: ListValue | null, other: Set<string>) => ({
		...(changes.includes("description")
			? { description: list?.description ?? "" }
			: {}),
		notes: changes.includes("notes")
			? (list?.items ?? []).filter((i) => noted.has(memberKey(i)))
			: [],
		order: changes.includes("order")
			? (list?.items ?? []).filter((i) => other.has(memberKey(i)))
			: [],
	});
	return {
		opnshelf: details(local, new Set(remoteByKey.keys())),
		remote: details(remote, localKeys),
		onlyOpnshelf: localItems.filter((i) => !remoteByKey.has(memberKey(i))),
		onlyRemote: remoteItems.filter((i) => !localKeys.has(memberKey(i))),
		inBoth: shared,
		changes,
		removedFromOpnshelf: removed(r, l),
		removedFromRemote: removed(l, r),
	};
};
// A local List key is its kind and record key.
const indexedLists = (
	entries: Pick<IntegrationEntry, "kind" | "localKey">[],
) => ({
	listRkeys: entries.flatMap((e) =>
		isListRecord(e) && e.localKey
			? [e.localKey.slice(e.localKey.indexOf(":") + 1)]
			: [],
	),
});
// What the last run read for an item in Needs attention, and what the index held.
type ReadVersion = { record: SyncRecord | null; indexed: string };
// Compare only the same media; scanning every link for every Watch
// blocks the API event loop for large remote histories.
const groupByMedia = (items: SyncRecord[]) => {
	const groups = new Map<string, SyncRecord[]>();
	for (const item of items) {
		const key = mediaKey(item);
		const group = groups.get(key);
		if (group) group.push(item);
		else groups.set(key, [item]);
	}
	return groups;
};

const enabled = (c: IntegrationConnection, r: Pick<SyncRecord, "kind">) =>
	r.kind === "watch"
		? c.watches
		: r.kind === "rating"
			? c.ratings
			: r.kind === "list"
				? c.lists
				: r.kind === "note"
					? c.notes
					: r.kind === "library"
						? c.library
						: r.kind === "review"
							? c.reviews
							: r.kind === "favorites"
								? c.favorites
								: c.watchlist;

class SyncRunYield extends Error {}

/**
 * The shared Integration sync loop (ADR 0049, ADR 0051): links, baselines,
 * conflicts, Needs attention, leases and the privacy barrier. A provider
 * subclass supplies its remote adapter, credentials and identity rules.
 */
export abstract class IntegrationSyncService<Credential>
	implements OnModuleInit, OnModuleDestroy
{
	protected readonly logger = new Logger(this.constructor.name);
	private timer?: NodeJS.Timeout;
	private busy = false;
	private readonly idleRuns: IdleRuns;
	// One tick runs per provider in this process. A failed interactive lease
	// claim asks that run to finish its current operation, then release the lease.
	// Check each phase boundary and per-entry loop before starting more work.
	private activeRun?: { id: string; yieldRequested: boolean };

	protected throwIfYieldRequested(c: IntegrationConnection): void {
		if (this.activeRun?.id === c.id && this.activeRun.yieldRequested)
			throw new SyncRunYield();
	}
	/** Stored on every connection row, e.g. "trakt". */
	protected abstract readonly provider: IntegrationProviderId;
	/** User-facing provider name in messages, e.g. "Trakt". */
	protected get name(): string {
		return INTEGRATION_PROVIDERS[this.provider];
	}
	protected abstract readonly remote: IntegrationRemote<Credential>;
	/** The record types and directions this provider's adapter implements. */
	protected abstract readonly capabilities: IntegrationCapabilities;
	/** How a User connects: a provider sign-in to open, or in place. */
	protected abstract readonly connectMethod: "oauth" | "repository";
	/**
	 * Start connecting. OAuth providers return the sign-in URL to open;
	 * repository providers connect at once and return nothing to open.
	 */
	abstract connectRequest(
		userDid: string,
		platform: "web" | "mobile",
		returnTo?: "onboarding",
	): Promise<{ url?: string; returnUrl?: string }>;
	protected abstract get configured(): boolean;
	/** A usable credential, refreshed if needed. Throws when the User must reconnect. */
	protected abstract credential(c: IntegrationConnection): Promise<Credential>;
	/** Whether the connection holds a credential at all. */
	protected abstract credentialed(c: IntegrationConnection): boolean;
	/** Release the provider credential on disconnect. Failures are logged, not fatal. */
	protected abstract revoke(c: IntegrationConnection): Promise<void>;
	/** Records covered by the scoped read that confirms a write to target. */
	protected abstract inReadScope(
		record: SyncRecord,
		target: SyncRecord,
		previous?: SyncRecord | null,
	): boolean;
	/** Whether two remote records describe the same title, for one TMDB match. */
	protected abstract sameRemoteTitle(
		record: SyncRecord,
		peer: SyncRecord,
	): boolean;
	/** The title identity a saved TMDB match applies to, or null if unknown. */
	protected abstract mappingKey(record: SyncRecord): string | null;
	/** Reject content the provider cannot hold, without truncating anything. */
	protected validateOutboundContent(record: SyncRecord): void {
		validateContent(record);
	}
	/** Reject a List the provider cannot hold, without truncating anything. */
	protected validateOutboundList(_value: ListValue): void {}

	/**
	 * By connection and local key. Reading a repository takes ten seconds or more,
	 * so Needs attention shows these while the index has not changed since. They can
	 * be private, so they go on disconnect and fifteen minutes after the last run.
	 * Losing them only brings back the slower read until the next run.
	 */
	private readonly lastRead = new Map<
		string,
		{ readAt: number; versions: Map<string, ReadVersion> }
	>();

	constructor(
		protected readonly prisma: PrismaService,
		protected readonly local: LocalSyncRecords,
		protected readonly config: BackendEnv,
		protected readonly watchLocks: WatchAccountLock,
	) {
		this.idleRuns = new IdleRuns(prisma);
	}
	onModuleInit() {
		if (this.config.NODE_ENV !== "test")
			this.timer = setInterval(
				() => void runInBackground(() => this.tick()),
				5000,
			);
	}
	onModuleDestroy() {
		if (this.timer) clearInterval(this.timer);
	}
	protected current(userDid: string) {
		return this.prisma.integrationConnection.findFirst({
			where: { userDid, provider: this.provider },
			orderBy: [{ updatedAt: "desc" }],
		});
	}
	async status(userDid: string) {
		const c = await this.prisma.integrationConnection.findFirst({
			where: { userDid, provider: this.provider },
			orderBy: [{ updatedAt: "desc" }],
			omit: { remoteSnapshot: true, remoteFeed: true },
		});
		const counts = c
			? await this.prisma.integrationEntry.groupBy({
					by: ["ignored"],
					where: {
						connectionId: c.id,
						issue: { not: null },
						OR: [{ eligible: true }, { linked: true }],
					},
					_count: true,
				})
			: [];
		return {
			configured: this.configured,
			syncState:
				c?.leaseUntil && c.leaseUntil > dbNow()
					? "running"
					: c?.status !== "active"
						? "idle"
						: c.lastError && c.nextRunAt > dbNow()
							? "waiting"
							: c.nextRunAt <= dbNow()
								? "queued"
								: "idle",
			nextCheckAt: c?.nextRunAt.toISOString(),
			status:
				c?.status === "active" && !c.initialised
					? "preparing"
					: (c?.status ?? "disconnected"),
			username: c?.username,
			direction: c?.direction ?? "both",
			watches: c?.watches ?? true,
			ratings: c?.ratings ?? true,
			lists: c?.lists ?? false,
			watchlist: c?.watchlist ?? false,
			favorites: c?.favorites ?? false,
			notes: c?.notes ?? false,
			library: c?.library ?? false,
			reviews: c?.reviews ?? false,
			contentPublicationConsent: c?.contentPublicationConsent ?? false,
			listPublicationConsent: c?.listPublicationConsent ?? false,
			historyScope: c?.historyScope ?? "all",
			publicationConsent: c?.publicationConsent ?? false,
			lastSuccessAt: c?.lastSuccessAt?.toISOString(),
			lastError: c?.lastError ?? undefined,
			rateLimited:
				(c?.status === "active" && isSyncRateLimitError(c.lastError)) ||
				undefined,
			remaining: c?.status === "active" ? c.remaining : 0,
			catchUpStartedAt:
				c?.status === "active" && c.initialised && c.remaining > 0
					? c.catchUpStartedAt?.toISOString()
					: undefined,
			catchUpTotal:
				c?.status === "active" && c.initialised && c.remaining > 0
					? c.remainingTotal
					: undefined,
			progress:
				c?.status === "active" && c.remaining && c.remainingTotal
					? Math.floor(
							((c.remainingTotal - c.remaining) / c.remainingTotal) * 100,
						)
					: undefined,
			capabilities: {
				records: [...this.capabilities.records],
				directions: [...this.capabilities.directions],
				connect: this.connectMethod,
			},
			needsAttention: counts.find((g) => !g.ignored)?._count ?? 0,
			ignored: counts.find((g) => g.ignored)?._count ?? 0,
		};
	}
	protected async locked<T>(
		c: Pick<IntegrationConnection, "id" | "accountId">,
		operation: (lease: () => Promise<void>, leaseId: string) => Promise<T>,
	): Promise<T> {
		const leaseId = randomUUID();
		const claim = await this.prisma.integrationConnection.updateMany({
			where: {
				id: c.id,
				OR: [{ leaseUntil: null }, { leaseUntil: { lt: dbNow() } }],
			},
			data: { leaseId, leaseUntil: dbDateFromNow(120_000) },
		});
		if (!claim.count) {
			if (this.activeRun?.id === c.id) this.activeRun.yieldRequested = true;
			throw syncBusy();
		}
		let lost = false;
		const lease = async () => {
			const updated = await this.prisma.integrationConnection.updateMany({
				where: { id: c.id, leaseId },
				data: { leaseUntil: dbDateFromNow(120_000) },
			});
			if (!updated.count) lost = true;
			if (lost)
				throw new ConflictException(
					coded("SYNC_OWNERSHIP_CHANGED", "Sync ownership changed. Try again."),
				);
		};
		const heartbeat = setInterval(
			() =>
				void lease().catch(() => {
					lost = true;
				}),
			30_000,
		);
		try {
			return await integrationRateLimitScope.run(c.accountId ?? c.id, () =>
				operation(lease, leaseId),
			);
		} finally {
			clearInterval(heartbeat);
			await this.prisma.integrationConnection.updateMany({
				where: { id: c.id, leaseId },
				data: { leaseId: null, leaseUntil: null },
			});
		}
	}
	async configure(userDid: string, dto: IntegrationSettings) {
		const { records, directions } = this.capabilities;
		if (!directions.includes(dto.direction))
			throw new BadRequestException(
				directions.length === 1 && directions[0] === "inbound"
					? `${this.name} supports incoming changes only.`
					: `${this.name} does not support this sync direction.`,
			);
		const unsupported = (
			Object.keys(SYNC_RECORD_TYPES) as (keyof SyncRecordTypes)[]
		).filter((type) => dto[type] && !records.includes(type));
		if (unsupported.length)
			throw new BadRequestException(
				`${this.name} cannot sync ${unsupported.map((type) => SYNC_RECORD_TYPES[type]).join(", ")}.`,
			);
		if (
			!dto.watches &&
			!dto.ratings &&
			!dto.lists &&
			!dto.watchlist &&
			!dto.favorites &&
			!dto.notes &&
			!dto.library &&
			!dto.reviews
		)
			throw new BadRequestException("Choose at least one record type.");
		if (
			dto.direction !== "outbound" &&
			(dto.watches || dto.ratings) &&
			!dto.publicationConsent
		)
			throw new BadRequestException(
				"Acknowledge that incoming Watches and Ratings become public.",
			);
		if (
			(dto.lists || dto.watchlist || dto.favorites) &&
			!dto.listPublicationConsent
		)
			throw new BadRequestException(
				"Acknowledge that private List contents may become public on the destination.",
			);
		if (
			(dto.notes || dto.library || dto.reviews) &&
			!dto.contentPublicationConsent
		)
			throw new BadRequestException(
				"Acknowledge that Notes, Library Items and Reviews may become public on the destination.",
			);
		const c = await this.requireConnection(userDid);
		this.assertConnected(c);
		await this.locked(c, async (lease) => {
			// A disconnect may have completed between the read above and the lease.
			this.assertConnected(
				await this.prisma.integrationConnection.findUniqueOrThrow({
					where: { id: c.id },
					select: { status: true },
				}),
			);
			await this.credential(c);
			await lease();
			const settings = { ...dto };
			settings.lists ??= false;
			settings.watchlist ??= false;
			settings.favorites ??= false;
			settings.notes ??= false;
			settings.library ??= false;
			settings.reviews ??= false;
			settings.contentPublicationConsent ??= false;
			settings.listPublicationConsent ??= false;
			await this.prisma.integrationConnection.update({
				select: { id: true },
				where: { id: c.id },
				data: {
					...settings,
					status: "active",
					initialised: false,
					remoteReadAt: null,
					nextRunAt: dbNow(),
					lastError: null,
				},
			});
		});
		return this.status(userDid);
	}
	/**
	 * A disconnected connection keeps its links for a later reconnect, but only
	 * the provider's connect flow may revive it. Providers without a stored
	 * credential (Popfeed) would otherwise resume from any settings request.
	 */
	protected assertConnected(c: Pick<IntegrationConnection, "status">) {
		if (c.status === "disconnected")
			throw new BadRequestException(`Connect ${this.name} first.`);
	}
	protected async requireConnection(userDid: string) {
		const c = await this.current(userDid);
		if (!c)
			throw new NotFoundException(
				coded("INTEGRATION_NOT_CONNECTED", `Connect ${this.name} first.`),
			);
		return c;
	}
	async action(
		userDid: string,
		action: "pause" | "resume" | "sync" | "disconnect",
	) {
		let c = await this.requireConnection(userDid);
		if (action !== "disconnect") this.assertConnected(c);
		if (action === "sync") {
			if (c.lastError && c.nextRunAt > dbNow()) return this.status(userDid);
			if (!this.credentialed(c) || c.status === "reconnect")
				throw new BadRequestException(`Reconnect ${this.name} first.`);
			if (!c.initialised && !c.publicationConsent && c.direction !== "outbound")
				throw new BadRequestException("Choose your sync settings first.");
			// Repeated requests join the current run. The conditional update also
			// covers a worker claiming the lease after this request read the row.
			// This only schedules work; the worker still takes the shared account lock.
			// Joining an active run deliberately does not enqueue another remote read.
			await this.prisma.integrationConnection.updateMany({
				where: {
					id: c.id,
					status: c.status,
					OR: [{ leaseUntil: null }, { leaseUntil: { lt: dbNow() } }],
				},
				data: {
					status: "active",
					nextRunAt: dbNow(),
					remoteReadAt: null,
					lastError: null,
				},
			});
			return this.status(userDid);
		}
		await this.locked(c, async () => {
			c = await this.prisma.integrationConnection.findUniqueOrThrow({
				where: { id: c.id },
			});
			if (action === "disconnect") {
				// Freeze first, even if remote revocation is temporarily unavailable.
				await this.prisma.$transaction(async (tx) => {
					await tx.integrationConnection.update({
						select: { id: true },
						where: { id: c.id },
						data: { status: "paused", pendingRateLimitWarnings: [] },
					});
					await cancelSyncRateLimitWarnings(tx, c);
				});
				try {
					await this.revoke(c);
				} catch {
					this.logger.warn(
						`${this.name} revocation failed; disconnect will clear local credentials.`,
					);
				}
				await this.prisma.integrationConnection.update({
					select: { id: true },
					where: { id: c.id },
					data: {
						status: "disconnected",
						accessToken: null,
						refreshToken: null,
						expiresAt: null,
						lastError: null,
					},
				});
				this.lastRead.delete(c.id);
			} else {
				// Re-read under the lease: a disconnect may have completed meanwhile.
				this.assertConnected(c);
				if (!this.credentialed(c) || c.status === "reconnect")
					throw new BadRequestException(`Reconnect ${this.name} first.`);
				if (
					!c.initialised &&
					!c.publicationConsent &&
					c.direction !== "outbound" &&
					action !== "pause"
				)
					throw new BadRequestException("Choose your sync settings first.");
				await this.prisma.integrationConnection.update({
					select: { id: true },
					where: { id: c.id },
					data: {
						status: action === "pause" ? "paused" : "active",
						nextRunAt: dbNow(),
						// A reconnected Trakt account resumes here: compare it completely.
						...(this.provider === "trakt" && action === "resume"
							? { remoteReadAt: null }
							: {}),
					},
				});
			}
		});
		return this.status(userDid);
	}
	/** How long account deletion waits for a running sync to release the lease. */
	protected deletionLeaseWaitMs = 10_000;
	/**
	 * Disconnect before account deletion. A running sync holds the lease, so
	 * wait briefly for it to finish instead of failing the deletion; if it is
	 * still busy, the SYNC_BUSY conflict lets the client retry.
	 */
	async disconnectForDeletion(userDid: string) {
		const deadline = nowMs() + this.deletionLeaseWaitMs;
		for (;;) {
			const current = await this.current(userDid);
			if (!current || current.status === "disconnected") return;
			try {
				await this.action(userDid, "disconnect");
				return;
			} catch (error) {
				if (!isSyncBusy(error) || nowMs() >= deadline) throw error;
				await new Promise((resolve) => setTimeout(resolve, 500));
			}
		}
	}
	/**
	 * Join the two halves of a List that could not be paired when first seen, or
	 * whose other half only appeared now. The watchlist and Favorites pair by role,
	 * whatever their problem; a custom List only when its short read is imported,
	 * or that would add a second copy.
	 */
	private async pairSplitLists(
		c: IntegrationConnection,
		entries: IntegrationEntry[],
		local: SyncRecord[],
		remote: SyncRecord[],
	) {
		const halves = entries.filter(
			(e) =>
				isListRecord(e) &&
				!e.linked &&
				!e.pending &&
				Boolean(e.localKey) !== Boolean(e.remoteKey),
		);
		if (!halves.length) return entries;
		const byRemoteKey = new Map(entries.map((e) => [e.remoteKey, e]));
		const byLocalKey = new Map(entries.map((e) => [e.localKey, e]));
		// A half, or a List that Sync has not seen before.
		const open = (e: IntegrationEntry | undefined) => !e || halves.includes(e);
		const unpaired = remote.filter((r) => !byRemoteKey.get(r.key)?.localKey);
		const joined = new Set<string>();
		for (const r of unpaired) {
			const remoteHalf = byRemoteKey.get(r.key);
			if (!isListRecord(r) || !open(remoteHalf)) continue;
			const byRole = r.kind !== "list";
			if (!byRole && (r.problem || !r.missingItems)) continue;
			const matches = candidates(r, local).filter((l) =>
				open(byLocalKey.get(l.key)),
			);
			if (matches.length !== 1) continue;
			const [l] = matches;
			const localHalf = byLocalKey.get(l.key);
			const entry = remoteHalf ?? localHalf;
			if (!entry || candidates(l, unpaired).length !== 1) continue;
			const ignored = Boolean(remoteHalf?.ignored || localHalf?.ignored);
			if (!byRole && ignored) continue;
			const localBase = localHalf ? readRecord(localHalf.localBase) : l;
			const remoteBase = remoteHalf ? readRecord(remoteHalf.remoteBase) : r;
			const data = {
				localKey: l.key,
				remoteKey: r.key,
				ignored,
				eligible: Boolean(
					remoteHalf?.eligible ||
						localHalf?.eligible ||
						// History that is out of scope stays so; only a new List is judged here.
						(!remoteHalf &&
							enabled(c, r) &&
							(c.initialised || c.historyScope === "all")),
				),
				// An ignored item needs an issue to stay in Ignored, where it can be
				// restored. Sync settles this one then if there is nothing to choose.
				issue: r.problem ?? (ignored ? LIST_CONFLICT : null),
			};
			const absorbed = remoteHalf && localHalf;
			await this.prisma.$transaction(async (tx) => {
				if (absorbed)
					await tx.integrationEntry.delete({
						select: { id: true },
						where: { id: absorbed.id },
					});
				await tx.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: {
						...data,
						localBase: json(localBase),
						remoteBase: json(remoteBase),
					},
				});
			});
			Object.assign(entry, data, { localBase, remoteBase });
			if (absorbed) joined.add(absorbed.id);
		}
		return entries.filter((e) => !joined.has(e.id));
	}
	protected async discover(
		c: IntegrationConnection,
		local: SyncRecord[],
		remote: SyncRecord[],
		known?: IntegrationEntry[],
	) {
		const entries = await this.pairSplitLists(
			c,
			known ??
				(await this.prisma.integrationEntry.findMany({
					where: { connectionId: c.id },
				})),
			local,
			remote,
		);
		const usedLocal = new Set(entries.map((e) => e.localKey));
		const usedRemote = new Set(entries.map((e) => e.remoteKey));
		const unpairedLocal = new Set(
			entries
				.filter((e) => !e.linked && !e.remoteKey && (e.issue || !e.pending))
				.map((e) => e.localKey),
		);
		const localByKey = new Map(local.map((r) => [r.key, r]));
		const remoteByKey = new Map(remote.map((r) => [r.key, r]));
		const pendingByMedia = new Map<string, IntegrationEntry[]>();
		for (const e of entries) {
			this.throwIfYieldRequested(c);
			if (!e.pending) continue;
			for (const desired of pendingTitles(e)) {
				const key = mediaKey(desired);
				const group = pendingByMedia.get(key);
				if (group) group.push(e);
				else pendingByMedia.set(key, [e]);
			}
		}
		const localByMedia = groupByMedia(local);
		const remoteByMedia = groupByMedia(remote);
		// Adopt a completed legacy recovery even if the process died before saving
		// its link. Never create a second PDS Watch over the recovered viewing.
		for (const e of entries) {
			this.throwIfYieldRequested(c);
			if (e.localKey || e.linked || e.pending) continue;
			const r = remoteByKey.get(e.remoteKey ?? "");
			if (!r || r.value === null || r.noCounterpart) continue;
			// Short comments did not sync before 2026-12-29, so their Review was saved separately.
			const wasComment = readRecord(e.remoteBase)?.problem && !r.problem;
			const separate = (l: SyncRecord) =>
				wasComment && e.kind === "review"
					? entries.find(
							(half) =>
								half.localKey === l.key &&
								!half.remoteKey &&
								!half.linked &&
								!half.pending,
						)
					: undefined;
			const matches = (localByMedia.get(mediaKey(r)) ?? []).filter(
				(l) =>
					(!usedLocal.has(l.key) || Boolean(separate(l))) && equivalent(l, r),
			);
			if (
				matches.length !== 1 ||
				(remoteByMedia.get(mediaKey(matches[0])) ?? []).filter((v) =>
					equivalent(v, matches[0]),
				).length !== 1
			)
				continue;
			const l = matches[0];
			const half = separate(l);
			const eligible = e.eligible || Boolean(half?.eligible);
			const ignored = e.ignored || Boolean(half?.ignored);
			const data = {
				localKey: l.key,
				eligible,
				linked: eligible,
				ignored,
				// An ignored item needs an issue to stay in Ignored, where it can be restored.
				issue: ignored ? "Choose which version to keep." : null,
			};
			const update = {
				select: { id: true },
				where: { id: e.id },
				data: { ...data, localBase: json(l) },
			};
			if (half)
				await this.prisma.$transaction(async (tx) => {
					await tx.integrationEntry.delete({
						select: { id: true },
						where: { id: half.id },
					});
					await tx.integrationEntry.update(update);
				});
			else await this.prisma.integrationEntry.update(update);
			Object.assign(e, data);
			usedLocal.add(l.key);
		}
		for (const e of entries) {
			this.throwIfYieldRequested(c);
			if (!e.pending || !isContentRecord(e) || e.remoteKey) continue;
			const intent = e.pending as { direction?: string; desired?: unknown };
			const desired = readRecord(intent.desired);
			if (intent.direction !== "push" || !desired) continue;
			const current = localByKey.get(e.localKey ?? "");
			const possible = (remoteByMedia.get(mediaKey(desired)) ?? []).filter(
				(r) => !r.problem && equivalent(desired, r) && !usedRemote.has(r.key),
			);
			const intents = (pendingByMedia.get(mediaKey(desired)) ?? []).filter(
				(other) =>
					other.pending &&
					(other.pending as { direction?: string }).direction === "push" &&
					equivalent(
						desired,
						readRecord((other.pending as { desired?: unknown }).desired),
					),
			);
			if (!current || possible.length !== 1 || intents.length !== 1) continue;
			await this.complete(e, desired, possible[0]);
			e.remoteKey = possible[0].key;
			usedRemote.add(possible[0].key);
			e.pending = null;
			e.linked = true;
		}
		for (const e of entries) {
			this.throwIfYieldRequested(c);
			if (!e.pending || !isListRecord(e)) continue;
			const intent = e.pending as { direction: string; desired?: unknown };
			const desired = readRecord(intent.desired);
			if (intent.direction !== "push" || e.remoteKey || !desired) continue;
			const possible = (remoteByMedia.get(mediaKey(desired)) ?? []).filter(
				(r) =>
					r.kind === desired.kind &&
					r.title === desired.title &&
					!usedRemote.has(r.key),
			);
			if (possible.some((r) => r.unreadable)) continue;
			if (possible.length === 1 && equivalent(desired, possible[0])) {
				const current = localByKey.get(e.localKey ?? "") ?? null;
				if (current && equivalent(current, desired)) {
					await this.complete(e, current, possible[0]);
					e.remoteKey = possible[0].key;
					usedRemote.add(possible[0].key);
					e.pending = null;
					e.linked = true;
					continue;
				}
			}
			if (possible.length === 1) {
				e.remoteKey = possible[0].key;
				usedRemote.add(possible[0].key);
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: e.id },
					data: {
						remoteKey: e.remoteKey,
						remoteBase: json(possible[0]),
						pending: Prisma.DbNull,
						issue:
							"A List creation was interrupted. Choose which version to keep before continuing.",
						resolution: null,
					},
				});
			}
		}
		const missingWatchMedia = new Set<string>();
		let missingWatchWithoutBase = false;
		for (const e of entries) {
			this.throwIfYieldRequested(c);
			if (!e.linked || !e.remoteKey || remoteByKey.has(e.remoteKey)) continue;
			const base = readRecord(e.remoteBase);
			if (base) missingWatchMedia.add(mediaKey(base));
			else missingWatchWithoutBase = true;
		}
		// The User may have posted a held Review on Trakt themselves. Link the two,
		// or releasing the hold would post it there a second time.
		for (const e of entries) {
			if (!heldForLength(e) || e.remoteKey || e.linked || e.pending) continue;
			const l = localByKey.get(e.localKey ?? "");
			const r =
				l &&
				(remoteByMedia.get(mediaKey(l)) ?? []).find(
					(r) => !usedRemote.has(r.key) && !r.problem && equivalent(l, r),
				);
			if (!r) continue;
			const data = {
				remoteKey: r.key,
				linked: true,
				// An ignored item needs an issue to stay in Ignored, where it can be restored.
				issue: e.ignored ? e.issue : null,
			};
			await this.prisma.integrationEntry.update({
				select: { id: true },
				where: { id: e.id },
				data: { ...data, localBase: json(l), remoteBase: json(r) },
			});
			Object.assign(e, data);
			usedRemote.add(r.key);
		}
		const newLocal = local.filter((r) => !usedLocal.has(r.key));
		const newRemote = remote.filter((r) => !usedRemote.has(r.key));
		const newRemoteByMedia = groupByMedia(newRemote);
		const creations: Prisma.IntegrationEntryCreateManyInput[] = [];
		const flush = async () => {
			if (!creations.length) return;
			await this.prisma.integrationEntry.createMany({ data: [...creations] });
			creations.length = 0;
		};
		try {
			for (const r of newRemote) {
				this.throwIfYieldRequested(c);
				// A write may have reached the remote before its acknowledgement was lost.
				// Let that durable intent claim the result before ordinary discovery.
				if (
					(pendingByMedia.get(mediaKey(r)) ?? []).some((e) => {
						if (
							!e.pending ||
							(e.pending as { direction?: string }).direction !== "push"
						)
							return false;
						const desired = readRecord(
							(e.pending as { desired?: unknown }).desired,
						);
						return (
							equivalent(desired, r) ||
							(r.unreadable &&
								isListRecord(r) &&
								!e.remoteKey &&
								desired?.kind === r.kind &&
								desired.title === r.title)
						);
					})
				)
					continue;
				const possibleReplacement =
					r.kind === "watch" &&
					(missingWatchWithoutBase || missingWatchMedia.has(mediaKey(r)));
				// Its counterpart may be known already, without a match.
				const nearUnpaired =
					r.kind === "watch" &&
					candidates(r, localByMedia.get(mediaKey(r)) ?? []).some((l) =>
						unpairedLocal.has(l.key),
					);
				const matches =
					r.mediaId || isListRecord(r)
						? candidates(
								r,
								(localByMedia.get(mediaKey(r)) ?? []).filter(
									(l) => !usedLocal.has(l.key),
								),
							)
						: [];
				const match =
					// The watchlist and Favorites pair by role, so one problem is enough.
					!nearUnpaired &&
					(!r.problem || (isListRecord(r) && r.kind !== "list")) &&
					matches.length === 1 &&
					((r.kind !== "watch" &&
						((!isListRecord(r) && !isContentRecord(r)) ||
							candidates(
								matches[0],
								newRemoteByMedia.get(mediaKey(matches[0])) ?? [],
							).length === 1)) ||
						((r.undated || (r.value !== null && matches[0].value !== null)) &&
							equivalent(matches[0], r) &&
							candidates(
								matches[0],
								newRemoteByMedia.get(mediaKey(matches[0])) ?? [],
							).length === 1))
						? matches[0]
						: null;
				const eligible =
					enabled(c, r) && (c.initialised || c.historyScope === "all");
				creations.push({
					connectionId: c.id,
					kind: r.kind,
					remoteKey: r.key,
					localKey: match?.key,
					localBase: json(match),
					remoteBase: json(r),
					linked: Boolean(
						eligible && match && !r.problem && equivalent(match, r),
					),
					eligible,
					issue: r.noCounterpart
						? null
						: (r.problem ??
							(!r.mediaId && !isListRecord(r)
								? "Choose a TMDB match for this title."
								: possibleReplacement ||
										nearUnpaired ||
										(!match && matches.length)
									? isListRecord(r)
										? "List pairing is ambiguous. Rename the Lists to distinguish them, then retry."
										: isContentRecord(r)
											? "Content pairing is ambiguous. Choose a matching record before retrying."
											: CONFIRM_SAME_WATCH
									: null)),
				});
				if (creations.length >= 500) await flush();
				if (match) usedLocal.add(match.key);
			}
			for (const l of newLocal) {
				this.throwIfYieldRequested(c);
				if (usedLocal.has(l.key)) continue;
				if (
					(pendingByMedia.get(mediaKey(l)) ?? []).some(
						(e) =>
							e.pending &&
							(e.pending as { direction?: string }).direction === "pull" &&
							pendingTitles(e).some((desired) => equivalent(desired, l)),
					)
				)
					continue;
				const near = candidates(
					l,
					(remoteByMedia.get(mediaKey(l)) ?? []).filter(
						(r) => !r.noCounterpart,
					),
				);
				// Sync did not see private Lists before 2026-12-28. One that is older
				// than the connection is history, not a List added since.
				const history =
					c.historyScope === "future" &&
					isListRecord(l) &&
					l.visibility === "private" &&
					l.createdAt !== undefined &&
					epochMs(l.createdAt) < c.createdAt.getTime();
				creations.push({
					connectionId: c.id,
					kind: l.kind,
					localKey: l.key,
					localBase: json(l),
					eligible:
						enabled(c, l) &&
						!history &&
						(c.initialised || c.historyScope === "all"),
					issue:
						near.length &&
						(l.kind === "watch" || isListRecord(l) || isContentRecord(l))
							? isListRecord(l)
								? "List pairing is ambiguous. Rename the Lists to distinguish them, then retry."
								: isContentRecord(l)
									? "Content pairing is ambiguous. Choose a matching record before retrying."
									: CONFIRM_SAME_WATCH
							: null,
				});
				if (creations.length >= 500) await flush();
			}
			await flush();
		} catch (error) {
			if (error instanceof SyncRunYield) await flush();
			throw error;
		}
	}
	async listIssues(userDid: string, query: IntegrationIssuesQuery) {
		const c = await this.requireConnection(userDid);
		const view: Prisma.IntegrationEntryWhereInput = {
			connectionId: c.id,
			issue: { not: null },
			OR: [{ eligible: true }, { linked: true }],
			ignored: query.view === "ignored",
		};
		const count = (where: Prisma.IntegrationEntryWhereInput) =>
			this.prisma.integrationEntry.count({ where });
		const inGroup = (group: IntegrationIssueGroup) =>
			count({ AND: [view, ISSUE_GROUPS[group]] });
		const [watchDates, ratings, lists, other] = await Promise.all([
			inGroup("watchDates"),
			inGroup("ratings"),
			inGroup("lists"),
			inGroup("other"),
		]);
		const groups = { watchDates, ratings, lists, other };
		const where = query.group
			? { AND: [view, ISSUE_GROUPS[query.group]] }
			: view;
		const total = query.group
			? groups[query.group]
			: watchDates + ratings + lists + other;
		const pageSize = query.pageSize ?? 20;
		const pagination = getPaginationMeta(
			total,
			(await this.pageOfItem(where, query.itemId, pageSize)) ?? query.page ?? 1,
			pageSize,
		);
		if (!total) return { ...pagination, groups, items: [] };
		const entries = await this.prisma.integrationEntry.findMany({
			where,
			orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			skip: (pagination.page - 1) * pagination.pageSize,
			take: pagination.pageSize,
		});
		const page = { ...pagination, groups, items: entries };
		const kinds = new Set(
			page.items.map((entry) => entry.kind as SyncRecord["kind"]),
		);
		const readLocal = (indexed: boolean) =>
			this.readShown(userDid, c, entries, kinds, indexed);
		let local = await readLocal(true);
		const lastRead = this.lastRead.get(c.id)?.versions;
		const known = new Map<string, SyncRecord | null>();
		if (lastRead) {
			const indexedByKey = new Map(local.map((r) => [r.key, r]));
			for (const e of entries) {
				if (!e.localKey) continue;
				const read = lastRead.get(e.localKey);
				if (
					read &&
					read.indexed === shownVersion(indexedByKey.get(e.localKey) ?? null)
				)
					known.set(e.localKey, read.record);
			}
		}
		if (
			entries.some(
				(e) => e.issue === LOCAL_CHANGED && !known.has(e.localKey ?? ""),
			)
		)
			local = await readLocal(false);
		else if (known.size)
			local = [
				...local.filter((r) => !known.has(r.key)),
				...[...known.values()].filter((r) => r !== null),
			];
		// A first conflict needs both versions to offer a choice. The index can
		// still lack the Opnshelf one, and then only Retry would be left.
		const present = new Set(local.map((r) => r.key));
		if (
			entries.some(
				(e) =>
					(isListRecord(e) || isContentRecord(e)) &&
					!e.linked &&
					e.remoteKey &&
					e.localKey &&
					!known.has(e.localKey) &&
					!present.has(e.localKey),
			)
		)
			local = await readLocal(false);
		const remote = records(c.remoteSnapshot);
		// Most pages need no title mappings. If needed, read only mapping payloads,
		// rather than materializing every issue and both of its full baselines.
		const pageRemoteKeys = new Set(entries.map((e) => e.remoteKey));
		const mappings = remote.some(
			(r) => pageRemoteKeys.has(r.key) && !isListRecord(r) && !r.mediaId,
		)
			? await this.prisma.integrationEntry.findMany({
					where,
					orderBy: { createdAt: "asc" },
					select: { remoteBase: true },
				})
			: entries;
		const localByKey = new Map(local.map((r) => [r.key, r]));
		const mapped = new Map(
			applyAcceptedGaps(
				applyMappings(remote, mappings, (r) => this.mappingKey(r)),
				entries,
				c.direction,
				localByKey,
			).map((r) => [r.key, r]),
		);
		const localCandidateKeys = new Set<string>();
		const remoteCandidateKeys = new Set<string>();
		// Build each index only if this page needs candidates from that side.
		let localByMedia: Map<string, SyncRecord[]> | undefined;
		let remoteByMedia: Map<string, SyncRecord[]> | undefined;
		const pageItems = page.items.map((e) => {
			const l = localByKey.get(e.localKey ?? "") ?? null;
			const r = mapped.get(e.remoteKey ?? "") ?? null;
			const source =
				l ?? r ?? readRecord(e.localBase) ?? readRecord(e.remoteBase);
			let matches: SyncRecord[] = [];
			if (
				source &&
				!r?.problem &&
				!isListRecord(source) &&
				(!e.linked || (l && !r))
			) {
				const key = mediaKey(source);
				let sameMedia: SyncRecord[];
				if (l) {
					remoteByMedia ??= groupByMedia(remote);
					sameMedia = remoteByMedia.get(key) ?? [];
				} else {
					localByMedia ??= groupByMedia(local);
					sameMedia = localByMedia.get(key) ?? [];
				}
				matches = e.linked ? sameMedia : candidates(source, sameMedia);
			}
			for (const match of matches)
				(l ? remoteCandidateKeys : localCandidateKeys).add(match.key);
			const removed =
				r?.unreadable && r.missingItems
					? removedByAccepting(e, l, r, c.direction as Direction)
					: [];
			// The ignored view only names its items.
			const lists = e.ignored
				? null
				: compareLists(e, l, r, c.direction as Direction);
			return { e, l, r, source, matches, removed, lists };
		});
		// Names exactly these conflicts, so a choice for all of them covers no other.
		const selection =
			query.group === "watchDates" || query.group === "ratings"
				? await this.selectionOf(where)
				: undefined;
		const { titleOf, mediaOf } = await this.memberTitles(
			pageItems.flatMap(({ removed, lists }) => [
				...removed,
				...(lists
					? [...lists.onlyOpnshelf, ...lists.onlyRemote, ...lists.inBoth]
					: []),
			]),
			pageItems.flatMap(({ source }) => source ?? []),
		);
		// A snapshot match is not necessarily available: another entry may already
		// own it. Offer only single-sided entries that resolve(link) can consume.
		const peers =
			localCandidateKeys.size || remoteCandidateKeys.size
				? await this.prisma.integrationEntry.findMany({
						where: {
							connectionId: c.id,
							kind: { in: [...kinds] },
							OR: [
								{ localKey: { in: [...localCandidateKeys] } },
								{ remoteKey: { in: [...remoteCandidateKeys] } },
							],
						},
						select: { id: true, localKey: true, remoteKey: true, linked: true },
					})
				: [];
		const availableLocal = new Map<string, string>();
		const availableRemote = new Map<string, string>();
		for (const peer of peers) {
			if (peer.linked || (peer.localKey && peer.remoteKey)) continue;
			if (peer.localKey) availableLocal.set(peer.localKey, peer.id);
			if (peer.remoteKey) availableRemote.set(peer.remoteKey, peer.id);
		}
		const details = (
			side: NonNullable<ReturnType<typeof compareLists>>["opnshelf"],
		) => ({
			...(side.description === undefined
				? {}
				: { description: side.description }),
			notes: side.notes.map((i) => ({ title: titleOf(i), note: i.notes })),
			order: side.order.map(titleOf),
		});
		return {
			...page,
			...(selection ? { selection } : {}),
			items: pageItems.map(({ e, l, r, source, matches, removed, lists }) => {
				const uncertain = unconfirmedCreate(e);
				return {
					recovery:
						r?.unreadable || r?.problem
							? ("retry" as const)
							: uncertain
								? ("verify" as const)
								: (l && r) || e.linked || e.issue === SOURCE_CHANGED
									? ("choose" as const)
									: ("retry" as const),
					remoteState: r
						? ("present" as const)
						: uncertain
							? ("unknown" as const)
							: ("missing" as const),
					id: e.id,
					kind: e.kind,
					issue: e.issue ?? "",
					ignored: e.ignored,
					...(source ? mediaOf(source) : {}),
					...(lists
						? {
								listComparison: {
									onlyOpnshelf: lists.onlyOpnshelf.map(titleOf),
									onlyRemote: lists.onlyRemote.map(titleOf),
									inBoth: lists.inBoth.map(titleOf),
									changes: lists.changes,
									opnshelf: details(lists.opnshelf),
									remote: details(lists.remote),
									removedFromOpnshelf: lists.removedFromOpnshelf.map(titleOf),
									removedFromRemote: lists.removedFromRemote.map(titleOf),
								},
							}
						: {}),
					...(r?.unreadable && r.missingItems
						? {
								missingItems: r.missingItems,
								listVersion: listVersion(r),
								removals: removed.map(titleOf),
							}
						: {}),
					opnshelfVersion: shownVersion(l),
					remoteVersion: shownRemoteVersion(r),
					opnshelf: display(l, this.name),
					// Clients offer title matching when the provider's record has no
					// TMDB ID. An ID TMDB rejected is just as unusable.
					remote: display(
						r && e.issue === TITLE_NOT_FOUND ? { ...r, mediaId: null } : r,
						this.name,
					),
					candidates: matches.flatMap((v) => {
						const owner = (l ? availableRemote : availableLocal).get(v.key);
						if (!owner || owner === e.id) return [];
						const item = display(v, this.name);
						return item
							? [{ ...item, ...(l ? {} : { version: shownVersion(v) }) }]
							: [];
					}),
				};
			}),
		};
	}
	private readShown(
		userDid: string,
		c: IntegrationConnection,
		entries: Pick<IntegrationEntry, "kind" | "localKey">[],
		kinds: ReadonlySet<SyncRecord["kind"]>,
		indexed: boolean,
	) {
		return this.local.snapshot(
			userDid,
			{
				...(indexed ? { indexed: indexedLists(entries) } : {}),
				lists: c.lists && kinds.has("list"),
				watchlist: c.watchlist && kinds.has("watchlist"),
				favorites: c.favorites && kinds.has("favorites"),
				notes: c.notes && kinds.has("note"),
				library: c.library && kinds.has("library"),
				reviews: c.reviews && kinds.has("review"),
			},
			kinds,
		);
	}
	/**
	 * What the index holds for Lists and content that need attention. Take it
	 * before the repository read it is kept with: an edit in between then makes the
	 * index differ later, instead of hiding behind the older repository version.
	 */
	private async indexedVersions(c: IntegrationConnection) {
		const waiting = (
			await this.prisma.integrationEntry.findMany({
				where: {
					connectionId: c.id,
					OR: [{ issue: { not: null } }, { resolution: { not: null } }],
					localKey: { not: null },
					kind: { notIn: ["watch", "rating"] },
				},
				select: { kind: true, localKey: true },
			})
		).filter(
			(e) =>
				(isListRecord(e) || isContentRecord(e)) &&
				enabled(c, { kind: e.kind as SyncRecord["kind"] }),
		);
		const versions = new Map<string, string>();
		if (!waiting.length) return versions;
		const indexed = new Map(
			(
				await this.readShown(
					c.userDid,
					c,
					waiting,
					new Set(waiting.map((e) => e.kind as SyncRecord["kind"])),
					true,
				)
			).map((r) => [r.key, r]),
		);
		for (const { localKey } of waiting)
			if (localKey)
				versions.set(localKey, shownVersion(indexed.get(localKey) ?? null));
		return versions;
	}
	/** Keep the versions a choice made now will be checked against. */
	private rememberRead(
		c: IntegrationConnection,
		localByKey: ReadonlyMap<string, SyncRecord>,
		indexed: ReadonlyMap<string, string>,
	) {
		if (!indexed.size) {
			this.lastRead.delete(c.id);
			return;
		}
		this.lastRead.set(c.id, {
			readAt: nowMs(),
			versions: new Map(
				[...indexed].map(([key, version]) => [
					key,
					{ record: localByKey.get(key) ?? null, indexed: version },
				]),
			),
		});
	}
	private async selectionOf(where: Prisma.IntegrationEntryWhereInput) {
		const entries = await this.prisma.integrationEntry.findMany({
			where,
			select: { id: true },
			orderBy: { id: "asc" },
		});
		return createHash("sha256")
			.update(entries.map((e) => e.id).join())
			.digest("hex");
	}
	/** The page that holds one item now, so items that come or go do not move it. */
	private async pageOfItem(
		where: Prisma.IntegrationEntryWhereInput,
		id: string | undefined,
		pageSize: number,
	) {
		if (!id) return null;
		const item = await this.prisma.integrationEntry.findFirst({
			where: { AND: [where, { id }] },
			select: { createdAt: true },
		});
		if (!item) return null;
		const before = await this.prisma.integrationEntry.count({
			where: {
				AND: [
					where,
					{
						OR: [
							{ createdAt: { lt: item.createdAt } },
							{ createdAt: item.createdAt, id: { lt: id } },
						],
					},
				],
			},
		});
		return Math.floor(before / pageSize) + 1;
	}
	/**
	 * Name List members and find the poster of items for a User. Opnshelf stores
	 * most titles; one that only the provider has is looked up on TMDB.
	 */
	private async memberTitles(items: ListMember[], shown: SyncRecord[]) {
		const media = [...items, ...shown.filter((r) => !isListRecord(r))];
		const ids = (movies: boolean) => [
			...new Set(
				media.flatMap((i) =>
					i.mediaId && (i.mediaType === "movie") === movies ? [i.mediaId] : [],
				),
			),
		];
		const [movieIds, showIds] = [ids(true), ids(false)];
		const [movies, shows] = await Promise.all([
			movieIds.length
				? this.prisma.movie.findMany({
						where: { movieId: { in: movieIds } },
						select: {
							movieId: true,
							title: true,
							releaseYear: true,
							posterPath: true,
						},
					})
				: [],
			showIds.length
				? this.prisma.show.findMany({
						where: { showId: { in: showIds } },
						select: {
							showId: true,
							title: true,
							firstAirYear: true,
							posterPath: true,
						},
					})
				: [],
		]);
		type Media = {
			title: string;
			year: number | null;
			posterPath: string | null;
		};
		const known = new Map<string, Media>([
			...movies.map(
				(m) => [`movie:${m.movieId}`, { ...m, year: m.releaseYear }] as const,
			),
			...shows.map(
				(s) => [`show:${s.showId}`, { ...s, year: s.firstAirYear }] as const,
			),
		]);
		const key = (i: Pick<SyncRecord, "mediaType" | "mediaId">) =>
			`${i.mediaType === "movie" ? "movie" : "show"}:${i.mediaId}`;
		const missing = [
			...new Set(items.filter((i) => i.mediaId).map(key)),
		].filter((k) => !known.has(k));
		if (missing.length)
			for (const [k, title] of await this.local.titles(missing))
				known.set(k, { ...title, posterPath: null });
		return {
			titleOf: (item: ListMember) => {
				const found = known.get(key(item));
				// The year tells apart titles that share a name.
				const title = found
					? found.year
						? `${found.title} (${found.year})`
						: found.title
					: item.mediaId
						? `${item.mediaType === "movie" ? "Movie" : "Show"} ${item.mediaId}`
						: "A title without a TMDB match";
				return item.mediaType === "season"
					? `${title} · Season ${item.season}`
					: item.mediaType === "episode"
						? `${title} · S${item.season} E${item.episode}`
						: title;
			},
			mediaOf: (record: SyncRecord) => {
				const found = isListRecord(record) ? undefined : known.get(key(record));
				return {
					...(found?.posterPath ? { posterPath: found.posterPath } : {}),
					...(found?.year ? { year: found.year } : {}),
				};
			},
		};
	}
	async resolveIssue(userDid: string, id: string, dto: IntegrationResolve) {
		const { directions } = this.capabilities;
		if (
			(dto.action === "opnshelf" && !directions.some((d) => d !== "inbound")) ||
			(dto.action === "remote" && !directions.some((d) => d !== "outbound"))
		)
			throw new BadRequestException(
				dto.action === "opnshelf"
					? `Sending changes to ${this.name} is not supported.`
					: `Bringing changes from ${this.name} is not supported.`,
			);
		try {
			return await this.applyResolution(userDid, id, dto);
		} catch (error) {
			// The HTTP log only records the status. Every rejection message here is a
			// fixed string without user input, so log it to explain a 4xx later. The
			// id comes from the URL unvalidated: JSON-encode it so it cannot forge lines.
			if (error instanceof HttpException && error.getStatus() < 500)
				this.logger.warn(
					`Resolve ${dto.action} on sync item ${JSON.stringify(id)} rejected with ${error.getStatus()}: ${error.message}`,
				);
			throw error;
		}
	}
	private async applyResolution(
		userDid: string,
		id: string,
		dto: IntegrationResolve,
	) {
		const c = await this.requireConnection(userDid);
		await this.locked(c, async (_lease, leaseId) => {
			const entry = await this.prisma.integrationEntry.findFirst({
				where: { id, connectionId: c.id },
			});
			if (!entry) throw new NotFoundException("Sync item not found.");
			const bulkWatchDates =
				dto.applyToAll &&
				entry.kind === "watch" &&
				entry.issue === WATCH_DATE_CONFLICT &&
				!entry.ignored &&
				entry.linked &&
				(dto.action === "remote" || dto.action === "opnshelf");
			const bulkIgnore =
				dto.applyToAll && (dto.action === "ignore" || dto.action === "undo");
			if (dto.applyToAll && !bulkIgnore && !bulkWatchDates)
				throw new BadRequestException("This choice cannot be applied in bulk.");
			if (
				!bulkIgnore &&
				((!entry.eligible && !entry.linked) ||
					(c.historyScope === "future" &&
						dto.action !== "undo" &&
						entry.kind === "watch" &&
						entry.issue === WATCH_DATE_CONFLICT))
			)
				throw new BadRequestException(
					"This existing item is outside your sync scope.",
				);
			if (
				["opnshelf", "remote"].includes(dto.action) &&
				applyAcceptedGaps(records(c.remoteSnapshot), [entry], c.direction).some(
					(r) => r.key === entry.remoteKey && r.unreadable,
				)
			)
				throw new BadRequestException(
					`${this.name} could not read this List. Retry in Needs attention before choosing a version.`,
				);
			const resolvingUnconfirmed =
				unconfirmedCreate(entry) && ["remote", "opnshelf"].includes(dto.action);
			if (resolvingUnconfirmed && !dto.confirmedRemoteMissing)
				throw new BadRequestException(
					`Check ${this.name} before replacing an unconfirmed transfer.`,
				);
			if (resolvingUnconfirmed) {
				// Recheck before discarding the original intent: it may have completed
				// since the User checked the remote or opened the confirmation.
				if (c.lastError && c.nextRunAt > dbNow())
					throw new BadRequestException(
						`Wait for the scheduled ${this.name} retry before resolving this transfer.`,
					);
				const desired = readRecord(
					(entry.pending as { desired?: unknown }).desired,
				);
				const remote = await this.remote.snapshot(
					await this.credential(c),
					c,
					leaseId,
				);
				const peers = await this.prisma.integrationEntry.findMany({
					where: {
						connectionId: c.id,
						id: { not: entry.id },
						remoteKey: { not: null },
					},
					select: { remoteKey: true },
				});
				const peerKeys = new Set(peers.map((peer) => peer.remoteKey));
				if (
					desired &&
					remote.some(
						(record) =>
							!peerKeys.has(record.key) &&
							(equivalent(desired, record) ||
								(isListRecord(desired) &&
									record.kind === desired.kind &&
									record.title === desired.title)),
					)
				)
					throw new BadRequestException(
						`${this.name} has a possible copy. Check again to reconcile it before choosing a version.`,
					);
			}
			if (
				dto.allRatings &&
				(entry.kind !== "rating" ||
					// Otherwise the choice would settle every Rating but this one.
					entry.issue !== RATING_CONFLICT ||
					!["remote", "opnshelf"].includes(dto.action))
			)
				throw new BadRequestException(
					"Bulk resolution is only available for Rating conflicts.",
				);
			if (
				isListRecord(entry) &&
				["match", "link", "separate"].includes(dto.action)
			)
				throw new BadRequestException(
					"Choose a List version, retry, or ignore this List.",
				);
			if (dto.action === "acceptMissing") {
				await this.acceptMissing(c, entry, dto);
			} else if (dto.action === "match") {
				const r = readRecord(entry.remoteBase);
				if (!r || !dto.mediaId)
					throw new BadRequestException("Choose a TMDB title.");
				// Another screen already replaced the rejected ID this choice was for.
				if (r.replacesMediaId && entry.issue !== TITLE_NOT_FOUND)
					throw new BadRequestException(
						"This title was already matched. Refresh Needs attention.",
					);
				await this.local.validateMatch(r, dto.mediaId);
				const peers = await this.prisma.integrationEntry.findMany({
					where: { connectionId: c.id },
				});
				const providerIds = new Map(
					records(c.remoteSnapshot).map((record) => [
						record.key,
						record.mediaId,
					]),
				);
				// Only a title TMDB rejected may have its provider ID replaced.
				const replacesMediaId =
					entry.issue === TITLE_NOT_FOUND
						? (providerIds.get(entry.remoteKey ?? "") ?? undefined)
						: undefined;
				for (const peer of peers) {
					const p = readRecord(peer.remoteBase);
					if (replacesMediaId && peer.id !== entry.id) {
						// A linked record that synced has its own baseline. The next run
						// compares it with the corrected title like any other remote change.
						if (peer.linked && peer.issue !== TITLE_NOT_FOUND) continue;
						// Ratings keep the provider's ID, and other peers may have a newer one.
						if (peer.kind !== entry.kind) continue;
						const providerId = providerIds.get(peer.remoteKey ?? "");
						if (providerId && providerId !== replacesMediaId) continue;
					}
					if (p && (peer.id === entry.id || this.sameRemoteTitle(r, p))) {
						const remoteBase = {
							...p,
							mediaId: dto.mediaId,
							...(replacesMediaId ? { replacesMediaId } : {}),
						};
						const pending = replacesMediaId
							? matchPending(peer.pending, remoteBase)
							: null;
						await this.prisma.integrationEntry.update({
							select: { id: true },
							where: { id: peer.id },
							data: {
								remoteBase: json(remoteBase),
								...(pending
									? { pending: pending as unknown as Prisma.InputJsonValue }
									: {}),
								...(peer.eligible || peer.linked
									? { issue: null, eligible: true }
									: {}),
							},
						});
					}
				}
			} else if (dto.action === "link") {
				const other = await this.prisma.integrationEntry.findFirst({
					where: {
						connectionId: c.id,
						...(entry.localKey
							? { remoteKey: dto.candidateKey }
							: { localKey: dto.candidateKey }),
					},
				});
				if (
					!other ||
					other.id === entry.id ||
					other.linked ||
					(other.localKey && other.remoteKey) ||
					(entry.linked &&
						records(c.remoteSnapshot).some((r) => r.key === entry.remoteKey)) ||
					!dto.candidateKey
				)
					throw new BadRequestException("Choose an unlinked candidate.");
				const l = readRecord(entry.localBase) ?? readRecord(other.localBase);
				const r = entry.linked
					? readRecord(other.remoteBase)
					: (readRecord(entry.remoteBase) ?? readRecord(other.remoteBase));
				if (l?.problem || r?.problem)
					throw new BadRequestException(
						"These records cannot be represented faithfully. Retry or ignore this item.",
					);
				if (!l || !r || mediaKey(l) !== mediaKey(r))
					throw new BadRequestException(
						"These records describe different titles.",
					);
				await this.prisma.$transaction(async (tx) => {
					await tx.integrationEntry.delete({ where: { id: other.id } });
					await tx.integrationEntry.update({
						where: { id },
						data: {
							localKey: l.key,
							remoteKey: r.key,
							localBase: json(l),
							remoteBase: json(r),
							linked: true,
							eligible: true,
							issue:
								equivalent(l, r) ||
								(l.kind === "watch" && c.historyScope === "future")
									? null
									: isContentRecord(l)
										? "Choose which version to keep."
										: WATCH_DATE_CONFLICT,
							// Older clients do not say what they showed; use what was compared here.
							resolution: isContentRecord(l)
								? `link${UNCHECKED}${dto.opnshelfVersion ?? shownVersion(l)}`
								: null,
							pending: Prisma.DbNull,
						},
					});
				});
			} else {
				const versioned = isListRecord(entry) || isContentRecord(entry);
				const unchecked = entry.resolution?.includes(UNCHECKED);
				const seen = [
					versioned
						? (dto.opnshelfVersion ?? "")
						: dto.allRatings
							? NOT_COMPARED
							: (dto.opnshelfVersion ?? NOT_COMPARED),
					dto.allRatings
						? BOTH_PRESENT
						: // Older clients showed what the last read returned.
							(dto.remoteVersion ??
							shownRemoteVersion(
								records(c.remoteSnapshot).find(
									(r) => r.key === entry.remoteKey,
								) ?? null,
							)),
				].join(UNCHECKED);
				const covered: Prisma.IntegrationEntryWhereInput = dto.applyToAll
					? {
							connectionId: c.id,
							ignored: dto.action === "undo",
							OR: [{ eligible: true }, { linked: true }],
							...(bulkWatchDates
								? BULK_CONFLICTS.watchDates
								: { issue: { not: null } }),
						}
					: dto.allRatings
						? {
								connectionId: c.id,
								ignored: false,
								OR: [{ eligible: true }, { linked: true }],
								...BULK_CONFLICTS.ratings,
							}
						: { id };
				// Sync can add or settle items after the User read the number.
				if (dto.expectedCount !== undefined) {
					const count = await this.prisma.integrationEntry.count({
						where: covered,
					});
					if (count !== dto.expectedCount)
						throw new ConflictException(
							`This now covers ${count} ${count === 1 ? "item" : "items"} instead of ${dto.expectedCount}. Check the items, then choose again.`,
						);
				}
				// One conflict can be settled while another appears, at the same count.
				if (
					dto.selection !== undefined &&
					dto.selection !== (await this.selectionOf(covered))
				)
					throw new ConflictException(
						"These items changed after they were shown here. Check them, then choose again.",
					);
				await this.prisma.integrationEntry.updateMany({
					where: covered,
					data:
						dto.action === "ignore"
							? { ignored: true }
							: dto.action === "undo"
								? { ignored: false }
								: {
										issue: null,
										...(dto.action === "remote" || dto.action === "opnshelf"
											? {
													acceptedListVersion: null,
													// checkChoices() drops it once the version is checked.
													...(versioned ? {} : { pending: Prisma.DbNull }),
												}
											: {}),
										// An acceptance that failed before its transfer was recorded
										// has lost its version, so only a new review can revive it.
										...(entry.acceptedListVersion &&
										!entry.pending &&
										!unchecked &&
										dto.action === "retry"
											? {
													acceptedMissingItems: null,
													acceptedListVersion: null,
												}
											: {}),
										ignored: false,
										eligible: true,
										resolution: bulkWatchDates
											? `bulk-${dto.action}`
											: ["remote", "opnshelf"].includes(dto.action)
												? `${dto.action}${UNCHECKED}${seen}`
												: // Another screen may retry before this choice was checked.
													unchecked
													? entry.resolution
													: dto.action === "separate"
														? dto.action
														: null,
									},
				});
			}
			await this.prisma.integrationConnection.update({
				select: { id: true },
				where: { id: c.id },
				data: { nextRunAt: dbNow(), remoteReadAt: null },
			});
		});
		return this.status(userDid);
	}
	/** Let one List sync without the items its provider counts but never returns. */
	private async acceptMissing(
		c: IntegrationConnection,
		entry: IntegrationEntry,
		{ listVersion: reviewed, opnshelfVersion }: IntegrationResolve,
	) {
		const remote = records(c.remoteSnapshot);
		const r = remote.find((v) => v.key === entry.remoteKey);
		if (!r?.unreadable || !r.missingItems || listVersion(r) !== reviewed)
			throw new BadRequestException(
				`This List changed on ${this.name}. Retry before syncing it without the missing items.`,
			);
		// A List that was unreadable when first seen could not be paired then. Pair
		// it now, or this sync would add a second copy of the same List.
		const unpaired =
			entry.localKey || entry.linked || entry.pending
				? []
				: await this.prisma.integrationEntry.findMany({
						where: {
							connectionId: c.id,
							kind: entry.kind,
							remoteKey: null,
							linked: false,
							ignored: false,
							pending: { equals: Prisma.DbNull },
						},
					});
		const peers = unpaired.filter((peer) => {
			const l = readRecord(peer.localBase);
			return l && candidates(r, [l]).length > 0;
		});
		const [peer] = peers;
		const peerRecord = readRecord(peer?.localBase);
		const paired = peerRecord
			? new Set(
					(
						await this.prisma.integrationEntry.findMany({
							where: {
								connectionId: c.id,
								kind: entry.kind,
								localKey: { not: null },
								remoteKey: { not: null },
							},
							select: { remoteKey: true },
						})
					).map((e) => e.remoteKey),
				)
			: null;
		// The Opnshelf List must match only this one, as in ordinary pairing.
		if (
			peers.length > 1 ||
			(peerRecord &&
				candidates(
					peerRecord,
					remote.filter((v) => v.kind === entry.kind && !paired?.has(v.key)),
				).length > 1)
		)
			throw new BadRequestException(
				"List pairing is ambiguous. Rename the Lists to distinguish them, then retry.",
			);
		await this.prisma.$transaction(async (tx) => {
			if (peer)
				await tx.integrationEntry.delete({
					select: { id: true },
					where: { id: peer.id },
				});
			await tx.integrationEntry.update({
				select: { id: true },
				where: { id: entry.id },
				data: {
					acceptedMissingItems: r.missingItems,
					acceptedListVersion: reviewed,
					issue: null,
					// A List paired just now was not shown; it must still be as recorded.
					resolution: `accept${UNCHECKED}${peerRecord ? shownVersion(peerRecord) : (opnshelfVersion ?? "")}`,
					ignored: false,
					eligible: true,
					...(peer
						? {
								localKey: peer.localKey,
								localBase: json(peerRecord),
							}
						: {}),
				},
			});
		});
	}
	async matches(userDid: string, id: string, query: string) {
		const c = await this.requireConnection(userDid);
		const entry = await this.prisma.integrationEntry.findFirst({
			where: { id, connectionId: c.id },
		});
		const record = readRecord(entry?.remoteBase);
		if (!record) throw new NotFoundException("Sync item not found.");
		return this.local.matches(
			record,
			(query?.trim() || record.title).slice(0, 200),
		);
	}
	/**
	 * Run every connection that is due, one at a time. Stopping after one
	 * capped a provider at one connection per timer interval, so idle
	 * connections fell behind once there were more than a couple of dozen.
	 * A connection runs at most once per tick, whatever its run left behind.
	 */
	async tick() {
		for (const [id, { readAt }] of this.lastRead)
			if (readAt < nowMs() - REMOTE_READ_MS) this.lastRead.delete(id);
		if (this.busy || !this.configured) return;
		this.busy = true;
		try {
			const ran = new Set<string>();
			for (;;) {
				const id = await this.runNext(ran);
				if (!id) return;
				ran.add(id);
			}
		} finally {
			this.busy = false;
			this.idleRuns.prune();
		}
	}
	/** Run the connection that has waited longest; returns its id, or null when none is due. */
	private async runNext(skip: ReadonlySet<string>): Promise<string | null> {
		let ran: string | null = null;
		try {
			const candidate = await this.prisma.integrationConnection.findFirst({
				select: { id: true, accountId: true, leaseUntil: true },
				where: {
					provider: this.provider,
					status: "active",
					nextRunAt: { lte: dbNow() },
					OR: [{ leaseUntil: null }, { leaseUntil: { lt: dbNow() } }],
					...(skip.size ? { id: { notIn: [...skip] } } : {}),
				},
				orderBy: { nextRunAt: "asc" },
			});
			if (!candidate || skip.has(candidate.id)) return null;
			ran = candidate.id;
			await this.locked(candidate, async (lease, leaseId) => {
				const owned = { id: candidate.id, leaseId };
				const due = { ...owned, status: "active", nextRunAt: { lte: dbNow() } };
				// Before the check for changes: a User action it blocks must be able to
				// ask for the lease, or it would wait for the complete run that may follow.
				const activeRun = { id: candidate.id, yieldRequested: false };
				this.activeRun = activeRun;
				// A lease that expired instead of being released belongs to a run that
				// never finished. Do not let Trakt's saved history vouch for it. Save that
				// before this run can yield: another process may remember the old read.
				if (this.provider === "trakt" && candidate.leaseUntil)
					await this.prisma.integrationConnection.updateMany({
						where: owned,
						data: { remoteReadAt: null },
					});
				const state = await this.prisma.integrationConnection.findUnique({
					where: due,
					omit: { remoteSnapshot: true, remoteFeed: true },
				});
				if (!state) return;
				const finishYield = () =>
					this.prisma.integrationConnection.updateMany({
						where: owned,
						data: { nextRunAt: dbDateFromNow(BUSY_RUN_MS) },
					});
				const signature = await this.idleSignature(state);
				// After an expired lease, process() yields and records that it was unfinished.
				if (activeRun.yieldRequested && !candidate.leaseUntil) {
					await finishYield();
					return;
				}
				// An expired lease belongs to a run that never finished: run completely.
				if (
					!candidate.leaseUntil &&
					this.idleRuns.unchanged(state, signature) &&
					(await this.finishIdleRun(state, due))
				)
					return;
				this.idleRuns.forget(state.id);
				// Claiming a lease does not make the pre-claim snapshot current.
				const c = await this.prisma.integrationConnection.findUnique({
					where: due,
				});
				if (!c) return;
				try {
					const idle = await this.process(c, lease, leaseId);
					if (idle && signature)
						this.idleRuns.remember(c.id, signature, c.remoteReadAt);
				} catch (caught) {
					if (caught instanceof SyncRunYield) {
						await finishYield();
						return;
					}
					const error = integrationFailure(caught);
					if (error instanceof WatchAccountBusyError) {
						await this.prisma.integrationConnection.updateMany({
							where: owned,
							data: { nextRunAt: dbDateFromNow(5000) },
						});
						return;
					}
					// lastError is overwritten by the next run, so this log is the only
					// lasting record of why a run failed. IntegrationError messages are
					// user-safe by contract; other exceptions log only their type.
					this.logger.warn(
						JSON.stringify({
							message: `${this.name} Sync run failed`,
							connectionId: c.id,
							category:
								error instanceof IntegrationError ? "provider" : "internal",
							error:
								error instanceof IntegrationError
									? error.message
									: error instanceof Error
										? error.constructor.name
										: typeof error,
							status:
								error instanceof IntegrationError ? error.status : undefined,
							retrySeconds:
								error instanceof IntegrationError ? error.retrySeconds : 60,
							response:
								error instanceof IntegrationError && "diagnostics" in error
									? error.diagnostics
									: undefined,
						}),
					);
					// Re-read: a credential refresh may already have recorded the failure.
					const failing =
						await this.prisma.integrationConnection.findUniqueOrThrow({
							where: owned,
							select: { status: true, lastError: true, failingSince: true },
						});
					const rateLimited =
						error instanceof IntegrationError && error.status === 429;
					const failureData = {
						lastError:
							error instanceof IntegrationError
								? rateLimited && !isSyncRateLimitError(error.message)
									? SYNC_RATE_LIMIT_ERROR
									: error.message
								: "Sync could not finish. Your data is retained; retry or reconnect if needed.",
						...(error instanceof IntegrationError && error.status === 401
							? { status: "reconnect" }
							: {}),
						// Every recovery path clears lastError, so a failure after a
						// healthy state starts a new episode for sync warnings.
						failingSince: failingSince(failing),
						nextRunAt: dbDateFromNow(
							(error instanceof IntegrationError ? error.retrySeconds : 60) *
								1000,
						),
						remoteReadAt: null,
					};
					const failure = await this.prisma.integrationConnection.updateMany({
						where: owned,
						data: {
							...failureData,
							// The same write records backoff and the warning, independently
							// of lastError and of any notification queue or device failure.
							...(rateLimited && !isSyncRateLimitError(failing.lastError)
								? {
										pendingRateLimitWarnings: {
											push: failureData.failingSince,
										},
									}
								: {}),
						},
					});
					if (!failure.count) return;
					const reconnect =
						error instanceof IntegrationError && error.status === 401;
					if (!c.lastError || (reconnect && c.status !== "reconnect"))
						captureProductEvent(
							this.config,
							c.userDid,
							reconnect
								? "integration_reconnect_required"
								: "integration_sync_failed",
							{
								provider: this.provider,
								direction: c.direction,
								error_category:
									error instanceof IntegrationError ? "provider" : "internal",
								http_status:
									error instanceof IntegrationError ? error.status : null,
							},
						);
				}
			});
		} catch {
			this.logger.warn(
				`${this.name} Sync tick could not complete; it will retry.`,
			);
		} finally {
			this.activeRun = undefined;
		}
		return ran;
	}
	/** What this run is about to read, or null when it can be neither skipped nor remembered. */
	private async idleSignature(state: ConnectionState) {
		try {
			return await this.idleRuns.signature(state);
		} catch {
			// Only an optimisation: without a signature the run reads everything.
			this.logger.warn(
				`${this.name} Sync could not check for changes; running completely.`,
			);
			return null;
		}
	}
	/** Finish like a run that found nothing to do, without reading the records again. */
	private async finishIdleRun(
		state: ConnectionState,
		due: Prisma.IntegrationConnectionWhereUniqueInput,
	) {
		const finished = await this.prisma.integrationConnection.updateMany({
			where: { ...due, remoteReadAt: state.remoteReadAt },
			data: {
				lastSuccessAt: dbNow(),
				nextRunAt: dbDateFromNow(IDLE_RUN_MS),
			},
		});
		return finished.count > 0;
	}
	protected async publicWatchOperation<T>(
		c: IntegrationConnection,
		work: (signal: AbortSignal, withWrite: WithAccountWrite) => Promise<T>,
		// The shared barrier already excludes a Watch privacy change and account
		// deletion. A snapshot pages through List and content repositories, so
		// holding the barrier exclusively would reject Watch writes meanwhile.
		// Transfers re-check the local snapshot under the write mutex.
		mode: AccountLockMode = "shared",
		phase = "snapshot",
	): Promise<T> {
		return this.watchLocks.run(
			c.userDid,
			async (signal, withWrite) => {
				const deleting = await this.prisma.backgroundJob.findFirst({
					where: {
						userDid: c.userDid,
						type: "account_deletion",
						status: { in: ["queued", "running", "waiting_retry"] },
					},
				});
				if (deleting)
					throw new SyncAccountUnavailable("Account deletion is in progress.");

				const owner = await this.prisma.user.findUniqueOrThrow({
					where: { did: c.userDid },
					select: {
						watchVisibility: true,
						watchPrivacyMigration: { select: { jobId: true } },
					},
				});
				if (
					c.watches &&
					(owner.watchVisibility !== "public" || owner.watchPrivacyMigration)
				)
					throw new SyncAccountUnavailable(
						"Watch sync requires a public Shelf with no privacy change in progress. Disable Watch sync to continue with Ratings.",
					);
				signal.throwIfAborted();
				return watchOperation.run(
					{ did: c.userDid, visibility: "public", signal },
					() => work(signal, withWrite),
				);
			},
			{ mode, background: true, operationName: `${this.provider}.${phase}` },
		);
	}

	private async recoverTraktWatchIds(
		c: IntegrationConnection,
		entries: IntegrationEntry[],
		localByKey: Map<string, SyncRecord>,
		remote: SyncRecord[],
		lease: () => Promise<void>,
	) {
		const remoteKeys = new Set(remote.map((record) => record.key));
		const owners = new Map(entries.map((entry) => [entry.remoteKey, entry]));
		const current = new Map<string, SyncRecord | null>();
		for (const record of remote) {
			if (record.kind !== "watch" || !record.mediaId || !record.value) continue;
			const key = fingerprint(record);
			current.set(key, current.has(key) ? null : record);
		}
		const missing = new Map<string, IntegrationEntry | null>();
		for (const entry of entries) {
			if (
				entry.kind !== "watch" ||
				!entry.remoteKey ||
				remoteKeys.has(entry.remoteKey)
			)
				continue;
			const base = readRecord(entry.remoteBase);
			if (!base?.mediaId || !base.value || base.key !== entry.remoteKey)
				continue;
			const key = fingerprint(base);
			missing.set(key, missing.has(key) ? null : entry);
		}

		const matches = [];
		for (const [key, entry] of missing) {
			const replacement = current.get(key);
			if (
				!replacement ||
				replacement.problem ||
				!entry ||
				(entry.localKey ? !localByKey.has(entry.localKey) : entry.linked) ||
				entry.ignored ||
				entry.pending ||
				entry.resolution ||
				(entry.eligible && !entry.linked) ||
				(entry.issue &&
					entry.issue !== this.replacedWatchIssue() &&
					!(
						!entry.eligible &&
						!entry.localKey &&
						entry.issue === CONFIRM_SAME_WATCH
					))
			)
				continue;
			const peer = owners.get(replacement.key);
			if (
				peer &&
				(peer.localKey ||
					peer.linked ||
					peer.ignored ||
					peer.pending ||
					peer.resolution ||
					(peer.issue && peer.issue !== CONFIRM_SAME_WATCH))
			)
				continue;
			matches.push({ entry, replacement, peer });
		}

		// Commit each batch before yielding. The peer and the old link must move
		// together, and a retry finds only IDs that still need to be recovered.
		for (let offset = 0; offset < matches.length; offset += 100) {
			this.throwIfYieldRequested(c);
			await lease();
			const batch = matches.slice(offset, offset + 100);
			await this.prisma.$transaction([
				this.prisma.integrationEntry.deleteMany({
					where: {
						id: { in: batch.flatMap(({ peer }) => (peer ? [peer.id] : [])) },
					},
				}),
				...batch.map(({ entry, replacement }) =>
					this.prisma.integrationEntry.update({
						where: { id: entry.id },
						select: { id: true },
						data: {
							remoteKey: replacement.key,
							remoteBase: json(replacement),
							issue: null,
						},
					}),
				),
			]);
		}
		return matches.length;
	}

	private replacedWatchIssue() {
		return `${this.name} replaced or added a Watch for this title. Confirm whether it is the same viewing before applying the deletion.`;
	}

	/**
	 * Read the remote side for one run. A null `remoteReadAt` asks for a complete
	 * read; otherwise an adapter may keep saved records it can prove unchanged,
	 * except for the kinds in `freshKinds`.
	 */
	protected readRemote(
		c: IntegrationConnection,
		token: Credential,
		leaseId: string | undefined,
		_freshKinds: ReadonlySet<string>,
	): Promise<SyncRecord[]> {
		return this.remote.snapshot(token, c, leaseId, () =>
			this.throwIfYieldRequested(c),
		);
	}
	/** Save a snapshot, unless another run took over this connection's lease. */
	private async saveSnapshot(
		c: IntegrationConnection,
		remote: SyncRecord[],
		remoteReadAt?: Date,
	) {
		const saved = await this.prisma.integrationConnection.updateMany({
			where: { id: c.id, ...(c.leaseId ? { leaseId: c.leaseId } : {}) },
			data: {
				remoteSnapshot: remote as unknown as Prisma.InputJsonValue,
				...(remoteReadAt ? { remoteReadAt } : {}),
			},
		});
		if (!saved.count)
			throw new ConflictException(
				coded("SYNC_OWNERSHIP_CHANGED", "Sync ownership changed. Try again."),
			);
		if (remoteReadAt) c.remoteReadAt = remoteReadAt;
	}
	/**
	 * True when this run's records are too old to link, delete or overwrite one,
	 * or, for a push, to write to the service at all.
	 */
	protected needsFreshRead(
		_c: IntegrationConnection,
		_kind: string,
		_decision: "push" | "pull",
	): boolean {
		return false;
	}

	/** Returns whether the run had nothing to do and left nothing waiting. */
	protected async process(
		c: IntegrationConnection,
		lease: () => Promise<void>,
		leaseId?: string,
	): Promise<boolean> {
		const startedAtRun = nowMs();
		let remote = records(c.remoteSnapshot);
		// Account reads and transfers share the privacy barrier, but slow
		// repository pagination must not prevent someone from adding a Watch to
		// their Shelf.
		let indexedVersions = await this.indexedVersions(c);
		let local = await this.publicWatchOperation(c, async () => {
			await lease();
			return this.local.snapshot(
				c.userDid,
				c,
				new Set(
					(["watch", "rating"] as const).filter((kind) => enabled(c, { kind })),
				),
			);
		});
		this.throwIfYieldRequested(c);
		const token = await this.credential(c);
		const known = await this.prisma.integrationEntry.findMany({
			where: { connectionId: c.id },
		});
		let recoveredWatchIds = 0;
		let postponed = false;
		const knownLocalKeys = new Set(known.map((e) => e.localKey));
		let localByKey = new Map(local.map((r) => [r.key, r]));
		// Record kinds this run may write to the service or link for the first time.
		const freshKinds = new Set<string>();
		for (const l of local)
			if (
				!freshKinds.has(l.kind) &&
				!knownLocalKeys.has(l.key) &&
				enabled(c, l) &&
				(c.direction !== "inbound" || this.needsFreshRead(c, l.kind, "pull"))
			)
				freshKinds.add(l.kind);
		if (c.direction !== "inbound") {
			for (const e of known)
				if (
					!freshKinds.has(e.kind) &&
					!e.ignored &&
					!coolingDown(e) &&
					(!e.issue || e.resolution || e.pending) &&
					enabled(c, { kind: e.kind as SyncRecord["kind"] }) &&
					(e.resolution === "opnshelf" ||
						e.resolution === "bulk-opnshelf" ||
						e.resolution?.startsWith(`opnshelf${UNCHECKED}`) ||
						e.pending ||
						fingerprint(localByKey.get(e.localKey ?? "") ?? null) !==
							fingerprint(readRecord(e.localBase)) ||
						(c.direction === "outbound" &&
							e.eligible &&
							!e.linked &&
							e.localKey))
				)
					freshKinds.add(e.kind);
		}
		if (
			freshKinds.size ||
			!c.remoteReadAt ||
			c.remoteReadAt.getTime() <= nowMs() - REMOTE_READ_MS
		) {
			remote = await this.readRemote(c, token, leaseId, freshKinds);
			await lease();
			this.throwIfYieldRequested(c);
			indexedVersions = await this.indexedVersions(c);
			local = await this.publicWatchOperation(c, async () => {
				await lease();
				return this.local.snapshot(
					c.userDid,
					c,
					new Set(
						(["watch", "rating"] as const).filter((kind) =>
							enabled(c, { kind }),
						),
					),
				);
			});
			// Added while a saved history was being reused: linking it to a remote
			// record that may be gone would later delete it. The next run handles it.
			const read = local.length;
			local = local.filter(
				(l) =>
					knownLocalKeys.has(l.key) || !this.needsFreshRead(c, l.kind, "push"),
			);
			postponed = local.length < read;
			localByKey = new Map(local.map((r) => [r.key, r]));
			if (
				this.provider === "trakt" &&
				c.watches &&
				!this.needsFreshRead(c, "watch", "push")
			)
				recoveredWatchIds = await this.recoverTraktWatchIds(
					c,
					known,
					localByKey,
					remote,
					lease,
				);
			await this.saveSnapshot(c, remote, dbNow());
		}
		remote = applyMappings(remote, known, (r) => this.mappingKey(r));
		const shortLists = new Map(
			remote.flatMap((r) => (r.unreadable ? [[r.key, r] as const] : [])),
		);
		remote = applyFirstImports(
			c,
			applyAcceptedGaps(remote, known, c.direction, localByKey),
			known,
			local,
		);
		const remoteByKey = new Map(remote.map((r) => [r.key, r]));
		await lease();
		// The provider returns everything again: a later gap needs a new choice.
		// Ignored items count too, so restoring one cannot revive an old choice.
		const complete = known.filter((e) => {
			const r = remoteByKey.get(e.remoteKey ?? "");
			return e.acceptedMissingItems && r && !r.unreadable && !r.missingItems;
		});
		// The gap that synced ends in the same way, also when no item changed.
		for (const e of known) {
			const base = readRecord(e.remoteBase);
			const r = base?.missingItems && remoteByKey.get(e.remoteKey ?? "");
			if (!base || !r || r.unreadable || r.missingItems) continue;
			const { missingItems: _missingItems, ...whole } = base;
			await this.prisma.integrationEntry.update({
				select: { id: true },
				where: { id: e.id },
				data: { remoteBase: json(whole) },
			});
			Object.assign(e, { remoteBase: whole });
		}
		if (complete.length) {
			await this.prisma.integrationEntry.updateMany({
				where: { id: { in: complete.map((e) => e.id) } },
				data: { acceptedMissingItems: null, acceptedListVersion: null },
			});
			for (const e of complete) {
				e.acceptedMissingItems = null;
				e.acceptedListVersion = null;
			}
		}
		await this.discover(
			c,
			local,
			remote,
			recoveredWatchIds ? undefined : known,
		);
		this.throwIfYieldRequested(c);
		if (!c.initialised) {
			// Initial comparison runs in the worker: large accounts never hold an HTTP request open.
			// Discovery already wrote baselines and eligibility for brand-new rows.
			// Only existing entries need rebasing when settings are saved again.
			const priorIds = new Set(known.map((entry) => entry.id));
			const unlinked = priorIds.size
				? await this.prisma.integrationEntry.findMany({
						where: { connectionId: c.id, linked: false },
					})
				: [];
			for (const e of unlinked) {
				if (!priorIds.has(e.id)) continue;
				this.throwIfYieldRequested(c);
				if (!enabled(c, { kind: e.kind as SyncRecord["kind"] })) continue;
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: e.id },
					data: {
						// Saving settings again repeats this comparison. Records that
						// entered scope since the first one stay in scope; only history
						// that was never eligible remains excluded.
						eligible: c.historyScope === "all" || e.eligible,
						localBase: json(localByKey.get(e.localKey ?? "") ?? null),
						remoteBase: json(
							remoteByKey.get(e.remoteKey ?? "") ?? readRecord(e.remoteBase),
						),
					},
				});
			}
			const prepared = await this.prisma.integrationConnection.updateMany({
				where: { id: c.id, ...(leaseId ? { leaseId } : {}) },
				data: {
					initialised: true,
					nextRunAt: dbNow(),
					remaining: 0,
					remainingTotal: 0,
					catchUpStartedAt: null,
				},
			});
			if (!prepared.count) return false;
			captureProductEvent(this.config, c.userDid, "integration_sync_prepared", {
				provider: this.provider,
				direction: c.direction,
				duration_ms: nowMs() - startedAtRun,
			});
			return false;
		}

		const entries = await this.prisma.integrationEntry.findMany({
			where: { connectionId: c.id, ignored: false },
			orderBy: { updatedAt: "asc" },
		});
		if (
			this.provider === "trakt" &&
			c.direction !== "outbound" &&
			c.historyScope === "all" &&
			c.watches
		)
			prioritizeRecentTraktWatches(entries, remoteByKey);

		const accepted = entries.filter((e) => e.acceptedMissingItems);
		await this.checkChoices(c, entries, localByKey, remoteByKey);
		this.rememberRead(c, localByKey, indexedVersions);
		// A rejected acceptance no longer covers its gap, and saving this run's
		// records must not present that List as complete.
		for (const entry of accepted) {
			const short = shortLists.get(entry.remoteKey ?? "");
			if (!short || entry.acceptedMissingItems) continue;
			const [current] = applyAcceptedGaps(
				[short],
				[entry],
				c.direction,
				localByKey,
			);
			remote[remote.findIndex((r) => r.key === short.key)] = current;
			remoteByKey.set(short.key, current);
		}

		const linkedRemoteKeys = new Set(
			entries.filter((e) => e.linked).map((e) => e.remoteKey),
		);
		let unlinkedMedia: Set<string> | undefined;
		const hasReplacement = (watch: SyncRecord) => {
			if (!unlinkedMedia) {
				unlinkedMedia = new Set<string>();
				for (const record of remote) {
					if (record.kind === "watch" && !linkedRemoteKeys.has(record.key))
						unlinkedMedia.add(mediaKey(record));
				}
			}
			return unlinkedMedia.has(mediaKey(watch));
		};
		let writes = 0;
		const startedAt = nowMs();
		// Once this run yields, the rest of the loop only counts what is left,
		// so clients can show how far a large catch-up has come.
		let stopped = false;
		let remaining = 0;
		let freshReadNeeded = false;
		for (const entry of entries) {
			this.throwIfYieldRequested(c);
			if (!enabled(c, { kind: entry.kind as SyncRecord["kind"] })) continue;
			if (coolingDown(entry)) continue;
			const l = localByKey.get(entry.localKey ?? "") ?? null;
			let r = remoteByKey.get(entry.remoteKey ?? "") ?? null;
			if (r && !isListRecord(r)) r = withMatch(r, readRecord(entry.remoteBase));
			// Nothing to import, and nothing that synced before to explain.
			if (r?.noCounterpart && !entry.linked && !entry.pending) {
				if (entry.issue) await this.clearIssue(entry);
				continue;
			}
			let resolution = entry.resolution;
			if (resolution === "bulk-remote" || resolution === "bulk-opnshelf") {
				if (!entry.pending && (!l || !r || c.historyScope === "future")) {
					await this.issue(entry.id, WATCH_DATE_CONFLICT);
					continue;
				}
				resolution = resolution.slice("bulk-".length);
			}
			// Older clients could link excluded Watches and create an initial date
			// choice. Keep both baselines; linking alone must not rewrite history.
			if (
				c.historyScope === "future" &&
				entry.kind === "watch" &&
				entry.linked &&
				entry.issue === WATCH_DATE_CONFLICT &&
				!entry.resolution &&
				!entry.pending
			) {
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: { issue: null },
				});
				entry.issue = null;
			}
			// Excluded history stays inert, including issues saved before this guard.
			// A later record edit enters scope even when its Watch date is historical.
			if (!entry.eligible && !entry.linked && !entry.pending) {
				// These records have never synced: absence cannot authorize restoring
				// one side or deleting the other. Only edits to present records enter scope.
				if (
					(!l && readRecord(entry.localBase)) ||
					(!r && readRecord(entry.remoteBase))
				)
					continue;
				if (
					fingerprint(l) === fingerprint(readRecord(entry.localBase)) &&
					fingerprint(r) === fingerprint(readRecord(entry.remoteBase))
				)
					continue;
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: { eligible: true },
				});
				entry.eligible = true;
			}
			// Never turn a failed read into an empty destination, even with a
			// pending transfer or an explicit version choice from an older screen.
			if (r?.unreadable) {
				if (entry.issue !== LOCAL_CHANGED)
					await this.issue(
						entry.id,
						r.problem ??
							`${this.name} could not read this List. Retry when ready.`,
					);
				continue;
			}
			if (stopped) {
				if (
					(!entry.issue || entry.resolution || entry.pending) &&
					!(r && !r.mediaId && !isListRecord(r)) &&
					(entry.pending ||
						decide(
							{
								linked: entry.linked,
								eligible: entry.eligible,
								localBase: readRecord(entry.localBase),
								remoteBase: readRecord(entry.remoteBase),
							},
							l,
							r,
							c.direction as Direction,
							resolution,
						) !== "none")
				)
					remaining++;
				continue;
			}
			if (
				entry.linked &&
				entry.kind === "watch" &&
				l &&
				!r &&
				!entry.resolution &&
				!entry.pending &&
				hasReplacement(l)
			) {
				await this.issue(entry.id, this.replacedWatchIssue());
				continue;
			}
			const base = {
				linked: entry.linked,
				eligible: entry.eligible,
				localBase: readRecord(entry.localBase),
				remoteBase: readRecord(entry.remoteBase),
				// Filling a List would import history that future-only sync excludes.
				fillEmpty: c.historyScope === "all",
			};
			// A Watch that never synced and is gone from both services leaves nothing
			// to ask. Delete the entry instead of only its issue: a Watch that returns
			// is then compared again, not transferred as a possible duplicate.
			if (
				entry.kind === "watch" &&
				entry.issue &&
				!l &&
				!r &&
				!entry.linked &&
				!entry.resolution &&
				!entry.pending
			) {
				await this.prisma.integrationEntry.delete({
					select: { id: true },
					where: { id: entry.id },
				});
				continue;
			}
			if (entry.issue && !entry.resolution && !entry.pending) {
				// Held before Sync could settle these items without a choice.
				const settled =
					heldForLength(entry) ||
					(r?.missingItems && entry.issue.includes(LIST_GAP)) ||
					(entry.issue === LIST_CONFLICT &&
						!entry.linked &&
						c.direction === "both" &&
						l &&
						r &&
						decide(base, l, r, "both") !== "conflict");
				if (!settled) continue;
				await this.clearIssue(entry);
			}
			if (l?.problem || r?.problem || (r && !r.mediaId && !isListRecord(r))) {
				await this.issue(
					entry.id,
					l?.problem ?? r?.problem ?? "Choose a TMDB match for this title.",
				);
				continue;
			}
			let decision = decide(base, l, r, c.direction as Direction, resolution);
			if (entry.pending) {
				const pendingDirection = (
					entry.pending as { direction: "push" | "pull" }
				).direction;
				if (
					(c.direction === "inbound" && pendingDirection === "push") ||
					(c.direction === "outbound" && pendingDirection === "pull")
				) {
					await this.issue(
						entry.id,
						"An interrupted transfer conflicts with your new direction. Choose which version to keep.",
					);
					continue;
				}
				decision = pendingDirection;
			}
			if (decision === "conflict") {
				await this.issue(
					entry.id,
					entry.kind === "rating"
						? RATING_CONFLICT
						: isListRecord(entry)
							? LIST_CONFLICT
							: "Both services changed this Watch. Choose which version to keep; choosing a missing version deletes the other.",
				);
				continue;
			}
			if (decision === "none") {
				// Nothing to transfer, so the reviewed version is in sync already.
				if (entry.acceptedListVersion)
					await this.prisma.integrationEntry.update({
						select: { id: true },
						where: { id: entry.id },
						data: { acceptedListVersion: null, resolution: null },
					});
				if (
					entry.eligible &&
					l &&
					r &&
					equivalent(l, r) &&
					(!entry.linked ||
						fingerprint(l) !== fingerprint(base.localBase) ||
						fingerprint(r) !== fingerprint(base.remoteBase))
				) {
					if (this.needsFreshRead(c, entry.kind, "pull")) {
						freshReadNeeded = true;
						stopped = true;
						remaining++;
					} else await this.complete(entry, l, r);
				}
				continue;
			}
			// A reused read may miss a remote change. Only a remote record that never
			// had a local copy is safe to import from it. Restoring one the User
			// deleted, and anything else, waits for the complete read of the next run.
			const firstImport =
				decision === "pull" &&
				!l &&
				!entry.linked &&
				!entry.localKey &&
				!resolution &&
				// An interrupted import may have been written and then deleted. Its
				// issue only describes the last attempt, so it cannot rule that out.
				!entry.pending;
			if (!firstImport && this.needsFreshRead(c, entry.kind, decision)) {
				freshReadNeeded = true;
				stopped = true;
				remaining++;
				continue;
			}
			await lease();
			// A failed transfer may leave this item half written.
			this.lastRead.get(c.id)?.versions.delete(entry.localKey ?? "");
			try {
				// Filling a List replaces it, so it must still be empty by now.
				const fills = isListRecord(entry) && !entry.linked && l && r;
				if (decision === "push" && (writes > 0 || fills)) {
					const sourceTarget = l ?? r ?? base.localBase ?? base.remoteBase;
					const target = sourceTarget && {
						...sourceTarget,
						remoteId: r?.remoteId ?? sourceTarget.remoteId,
					};
					if (!target) throw new Error("Missing transfer target.");
					const current = keepAcceptedGaps(
						applyAcceptedGaps(
							applyMappings(
								await this.remote.readForRecord(token, {
									...target,
									remoteId: r?.remoteId ?? target.remoteId,
								}),
								entries,
								(r) => this.mappingKey(r),
							),
							entries,
							c.direction,
						),
						remote,
					);
					if (
						!sameLocalSnapshot(
							remote.filter((record) => this.inReadScope(record, target, r)),
							current,
						)
					)
						throw new SyncSnapshotChanged(
							`${this.name} changed during transfer. Sync will read a fresh snapshot.`,
							0,
							5,
						);
				}
				const transferred = await this.publicWatchOperation(
					c,
					async (_signal, withWrite) => {
						const currentMatches = await withWrite(async () => {
							await lease();
							const current = await this.local.snapshot(
								c.userDid,
								{
									lists: entry.kind === "list",
									watchlist: entry.kind === "watchlist",
									favorites: entry.kind === "favorites",
									notes: entry.kind === "note",
									library: entry.kind === "library",
									reviews: entry.kind === "review",
								},
								new Set([entry.kind as SyncRecord["kind"]]),
							);
							// A manual edit can land between transfers. Replan next tick rather
							// than duplicate a new Watch or export/delete a stale local version.
							return sameLocalSnapshot(
								local.filter((record) => record.kind === entry.kind),
								current.filter((record) => record.kind === entry.kind),
							);
						});
						if (!currentMatches) return false;
						// Outbound remote I/O holds only the privacy/deletion barrier.
						// Manual Watches can proceed; complete() records the pinned old
						// source so a concurrent edit is reconciled on the next tick.
						await lease();
						const result = await this.transfer(
							c,
							entry,
							l,
							r,
							remote,
							token,
							decision,
						);
						if (decision === "push") {
							unlinkedMedia = undefined;
							remoteByKey.clear();
							for (const record of remote) remoteByKey.set(record.key, record);
							entry.remoteKey = result?.key ?? entry.remoteKey;
							if (entry.remoteKey) linkedRemoteKeys.add(entry.remoteKey);
						}
						if (decision === "pull") {
							local = local.filter(
								(record) => record.key !== l?.key && record.key !== result?.key,
							);
							if (l) localByKey.delete(l.key);
							if (result) {
								local.push(result);
								localByKey.set(result.key, result);
							}
						}
						return true;
					},
					decision === "push" ? "shared" : "exclusive",
					`transfer.${decision}`,
				);
				if (!transferred) {
					stopped = true;
					remaining++;
					continue;
				}
				writes++;
			} catch (caught) {
				const error = integrationFailure(caught);
				if (error instanceof WatchAccountBusyError) {
					stopped = true;
					remaining++;
					continue;
				}
				if (
					error instanceof SyncAccountUnavailable ||
					error instanceof SyncSnapshotChanged ||
					error instanceof ConflictException
				)
					throw error;
				if (
					error instanceof IntegrationError &&
					error.status >= 400 &&
					error.status < 500 &&
					![401, 408, 429, 499].includes(error.status) &&
					!entry.remoteKey
				)
					await this.prisma.integrationEntry.update({
						select: { id: true },
						where: { id: entry.id },
						data: { pending: Prisma.DbNull },
					});
				if (
					error instanceof IntegrationUnavailable ||
					(error instanceof IntegrationError &&
						[401, 429].includes(error.status))
				)
					throw error;
				await this.issue(
					entry.id,
					decision === "pull" && error instanceof TmdbNotFoundError
						? TITLE_NOT_FOUND
						: error instanceof Error &&
								!(error instanceof Prisma.PrismaClientKnownRequestError)
							? // An automatic retry must not bring the outdated version back.
								entry.issue === LOCAL_CHANGED
								? LOCAL_CHANGED
								: error.message
							: "This item could not sync. Retry when ready.",
				);
				// A failed outbound write may have changed the remote without confirmation.
				if (decision === "push") stopped = true;
			}
			// Bound each catch-up batch; List/content writes can themselves span many
			// records. Watches/Ratings share one full read, with scoped freshness checks.
			if (
				(decision === "push" &&
					(isListRecord(entry) || isContentRecord(entry))) ||
				writes >= 10 ||
				nowMs() - startedAt >= 30_000
			)
				stopped = true;
		}
		const published = await this.prisma.integrationConnection.updateMany({
			where: { id: c.id, ...(leaseId ? { leaseId } : {}) },
			data: {
				lastSuccessAt: dbNow(),
				lastError: null,
				nextRunAt: dbDateFromNow(
					writes || remaining ? BUSY_RUN_MS : IDLE_RUN_MS,
				),
				...(freshReadNeeded ? { remoteReadAt: null } : {}),
				remaining,
				// Do not invent a start time for a backlog already present at rollout.
				catchUpStartedAt: remaining
					? c.remaining > 0
						? c.catchUpStartedAt
						: dbDateFromMs(startedAtRun)
					: null,
				// The largest backlog since sync last caught up, so progress
				// only moves forward while new changes trickle in.
				remainingTotal: remaining
					? Math.max(c.remainingTotal, remaining + writes)
					: 0,
			},
		});
		if (!published.count) return false;
		// Links written by this run change the next signature, so they need no check.
		const idle =
			!writes &&
			!remaining &&
			!postponed &&
			!freshReadNeeded &&
			!freshKinds.size;
		if (!isProductAnalyticsEnabled(this.config)) return idle;
		const needsAttention = await this.prisma.integrationEntry
			.count({
				where: {
					connectionId: c.id,
					issue: { not: null },
					ignored: false,
					OR: [{ eligible: true }, { linked: true }],
				},
			})
			.catch(() => null);
		const previousAttention = known.filter(
			(e) => e.issue && !e.ignored && (e.eligible || e.linked),
		).length;
		// A backlog that waits unchanged would report again on every check.
		if (
			writes ||
			(c.remaining > 0 && !remaining) ||
			c.lastError ||
			needsAttention !== previousAttention
		)
			captureProductEvent(
				this.config,
				c.userDid,
				"integration_sync_completed",
				{
					provider: this.provider,
					direction: c.direction,
					duration_ms: nowMs() - startedAtRun,
					transferred_count: writes,
					remaining_count: remaining,
					needs_attention_count: needsAttention,
					caught_up: remaining === 0 && needsAttention === 0,
				},
			);
		if (needsAttention !== null && needsAttention !== previousAttention)
			captureProductEvent(
				this.config,
				c.userDid,
				"integration_attention_changed",
				{
					provider: this.provider,
					needs_attention_count: needsAttention,
				},
			);
		if (c.lastError)
			captureProductEvent(
				this.config,
				c.userDid,
				"integration_sync_recovered",
				{ provider: this.provider },
			);
		return idle;
	}
	/**
	 * Needs attention shows Lists and content from the index, which can trail the
	 * repository. Apply a choice only if the repository still holds the version
	 * the User saw, and the provider too: choosing its version once it is gone would
	 * delete the one in Opnshelf. Otherwise ask again. The stored choice keeps that version until
	 * its transfer is recorded, so a run that stops first checks it again.
	 */
	private async checkChoices(
		c: IntegrationConnection,
		entries: IntegrationEntry[],
		localByKey: ReadonlyMap<string, SyncRecord>,
		remoteByKey: ReadonlyMap<string, SyncRecord>,
	) {
		const chosen = entries.flatMap((entry) => {
			const [action, seen, seenRemote] =
				entry.resolution?.split(UNCHECKED) ?? [];
			return seen !== undefined &&
				enabled(c, { kind: entry.kind as SyncRecord["kind"] })
				? [{ entry, action, seen, seenRemote }]
				: [];
		});
		// Older clients do not send a version. Compare with the index instead.
		const unversioned = chosen.filter(({ seen }) => !seen);
		const kinds = new Set(
			unversioned.map(({ entry }) => entry.kind as SyncRecord["kind"]),
		);
		const indexed = new Map(
			(unversioned.length
				? await this.local.snapshot(
						c.userDid,
						{
							indexed: indexedLists(unversioned.map(({ entry }) => entry)),
							lists: kinds.has("list"),
							watchlist: kinds.has("watchlist"),
							favorites: kinds.has("favorites"),
							notes: kinds.has("note"),
							library: kinds.has("library"),
							reviews: kinds.has("review"),
						},
						kinds,
					)
				: []
			).map((r) => [r.key, r]),
		);
		for (const { entry, action, seen, seenRemote } of chosen) {
			const key = entry.localKey ?? "";
			const current = localByKey.get(key) ?? null;
			const remote = remoteByKey.get(entry.remoteKey ?? "") ?? null;
			const localUnchanged =
				seen === NOT_COMPARED ||
				shownVersion(current) ===
					(seen || shownVersion(indexed.get(key) ?? null));
			const remoteUnchanged =
				seenRemote === undefined ||
				// A failed read has its own issue, and never counts as a version.
				remote?.unreadable ||
				(seenRemote === BOTH_PRESENT
					? current !== null && remote !== null
					: shownRemoteVersion(remote) === seenRemote);
			if (localUnchanged && action === "link") {
				// Start from what is there now, not from what synced last: a difference
				// between the two is a choice, never an edit to send or bring over.
				const base = readRecord(entry.remoteBase);
				const found = remoteByKey.get(entry.remoteKey ?? "");
				const other = found ? withMatch(found, base) : null;
				const issue = equivalent(current, other)
					? null
					: "Choose which version to keep.";
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: {
						resolution: null,
						issue,
						localBase: json(current),
						remoteBase: json(other ?? base),
					},
				});
				Object.assign(entry, {
					resolution: null,
					issue,
					localBase: current,
					remoteBase: other ?? base,
				});
				continue;
			}
			if (localUnchanged && remoteUnchanged) {
				entry.resolution =
					action === "remote" || action === "opnshelf" ? action : null;
				const replaced = entry.resolution && entry.pending;
				// An unconfirmed creation stays known until this choice is under way.
				const forget = replaced && !unconfirmedCreate(entry);
				if (replaced) entry.pending = null;
				if (forget)
					await this.prisma.integrationEntry.update({
						select: { id: true },
						where: { id: entry.id },
						data: { pending: Prisma.DbNull },
					});
				continue;
			}
			// The interrupted transfer belongs to a version nobody reviewed.
			const forget = !unconfirmedCreate(entry);
			// Linking a deleted record would delete the other one as well, and linking
			// an edited one would overwrite it.
			const unlink = action === "link";
			const data = {
				issue: localUnchanged
					? `This item changed on ${this.name} after it was shown here. Check both versions, then choose again.`
					: LOCAL_CHANGED,
				resolution: null,
				acceptedMissingItems: null,
				acceptedListVersion: null,
				...(unlink ? { linked: false, localKey: null } : {}),
			};
			await this.prisma.$transaction(async (tx) => {
				await tx.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: {
						...data,
						...(forget ? { pending: Prisma.DbNull } : {}),
						...(unlink ? { localBase: Prisma.DbNull } : {}),
					},
				});
				// Linking absorbed the Opnshelf half; it needs a choice again too.
				if (unlink && current)
					await tx.integrationEntry.create({
						select: { id: true },
						data: {
							connectionId: entry.connectionId,
							kind: entry.kind,
							localKey: current.key,
							localBase: json(current),
							eligible: true,
							issue: LOCAL_CHANGED,
						},
					});
			});
			Object.assign(
				entry,
				data,
				forget ? { pending: null } : {},
				unlink ? { localBase: null } : {},
			);
		}
	}
	protected issue(id: string, issue: string) {
		return this.prisma.integrationEntry.update({
			select: { id: true },
			where: { id },
			data: { issue, resolution: null },
		});
	}
	private async clearIssue(entry: IntegrationEntry) {
		await this.prisma.integrationEntry.update({
			select: { id: true },
			where: { id: entry.id },
			data: { issue: null },
		});
		entry.issue = null;
	}
	protected complete(
		entry: IntegrationEntry,
		l: SyncRecord | null,
		r: SyncRecord | null,
	) {
		return this.prisma.integrationEntry.update({
			select: { id: true },
			where: { id: entry.id },
			data: {
				localKey: l?.key ?? entry.localKey,
				remoteKey: r?.key ?? entry.remoteKey,
				localBase: json(l),
				remoteBase: json(r),
				linked: true,
				eligible: true,
				issue: null,
				resolution: null,
				pending: Prisma.DbNull,
				acceptedListVersion: null,
			},
		});
	}
	protected async transfer(
		c: IntegrationConnection,
		entry: IntegrationEntry,
		local: SyncRecord | null,
		remote: SyncRecord | null,
		snapshot: SyncRecord[],
		token: Credential,
		direction: "push" | "pull",
	) {
		const pending = entry.pending as {
			direction: "push" | "pull";
			desired: SyncRecord | null;
			previous: SyncRecord | null;
			source?: SyncRecord | null;
		} | null;
		let desired = pending
			? readRecord(pending.desired)
			: direction === "push"
				? local
				: remote;
		const previous = pending
			? readRecord(pending.previous)
			: direction === "push"
				? remote
				: local;
		const source = direction === "push" ? local : remote;
		if (
			!pending &&
			direction === "push" &&
			desired &&
			previous &&
			isListRecord(desired)
		)
			desired = placeMembers(desired, previous);
		if (
			!pending &&
			desired &&
			previous &&
			isListRecord(desired) &&
			c.direction !== "both"
		) {
			const value = listValue(desired);
			const unrelated = unrelatedMembers(entry, desired, previous, direction);
			desired = {
				...desired,
				value: encodeList({ ...value, items: [...value.items, ...unrelated] }),
			};
		}
		if (
			pending &&
			fingerprint(source) !==
				fingerprint(pending.source === undefined ? desired : pending.source)
		) {
			if (!unconfirmedCreate(entry))
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: { pending: Prisma.DbNull },
				});
			throw new Error(
				unconfirmedCreate(entry)
					? `The source changed while ${this.name} creation was unconfirmed. Check ${this.name} before choosing a version.`
					: SOURCE_CHANGED,
			);
		}
		if (
			pending &&
			direction === "push" &&
			remote &&
			fingerprint(remote) !== fingerprint(previous) &&
			!equivalent(remote, desired)
		) {
			await this.prisma.integrationEntry.update({
				select: { id: true },
				where: { id: entry.id },
				data: { pending: Prisma.DbNull },
			});
			throw new Error(
				`${this.name} changed during an interrupted transfer. Choose which version to keep.`,
			);
		}
		if (direction === "push" && desired && isContentRecord(desired)) {
			try {
				this.validateOutboundContent(desired);
			} catch (error) {
				if (pending)
					await this.prisma.integrationEntry.update({
						select: { id: true },
						where: { id: entry.id },
						data: { pending: Prisma.DbNull },
					});
				throw error;
			}
		}
		if (!pending && desired && isListRecord(desired)) {
			const value = listValue(desired);
			validateList(value);
			this.validateOutboundList(value);
		}
		// From here on the choice belongs to this transfer, which may leave the
		// destination half written. Checking its version again would only fail.
		await this.prisma.integrationEntry.update({
			select: { id: true },
			where: { id: entry.id },
			data: {
				resolution: entry.resolution,
				...(pending
					? {}
					: {
							pending: {
								direction,
								desired,
								previous,
								source,
							} as unknown as Prisma.InputJsonValue,
						}),
			},
		});
		if (direction === "pull") {
			if (
				!(isContentRecord(desired ?? previous ?? { kind: "watch" })
					? c.contentPublicationConsent
					: isListRecord(desired ?? previous ?? { kind: "watch" })
						? c.listPublicationConsent
						: c.publicationConsent)
			)
				throw new Error(
					"Acknowledge public publication in sync settings first.",
				);
			if (
				desired &&
				(isListRecord(desired) || isContentRecord(desired)) &&
				!previous &&
				!entry.localKey
			) {
				entry.localKey = `${desired.kind}:${TID.nextStr()}`;
				await this.prisma.integrationEntry.update({
					select: { id: true },
					where: { id: entry.id },
					data: { localKey: entry.localKey },
				});
			}
			const result = await this.local.write(
				c.userDid,
				c.id,
				desired,
				previous,
				entry.localKey?.slice(entry.localKey.indexOf(":") + 1),
			);
			await this.complete(
				entry,
				result,
				desired && isListRecord(desired) ? remote : desired,
			);
			return result;
		}
		const lastLocal = readRecord(entry.localBase);
		if (!desired && lastLocal)
			await this.local.confirmDeleted(c.userDid, lastLocal);
		if (desired?.kind === "watch") {
			const collisions = snapshot.filter(
				(r) => r.key !== previous?.key && equivalent(desired, r),
			);
			if (collisions.length) {
				const used = await this.prisma.integrationEntry.findFirst({
					where: {
						connectionId: c.id,
						remoteKey: { in: collisions.map((r) => r.key) },
						id: { not: entry.id },
					},
				});
				if (pending && collisions.length === 1 && !used) {
					await this.complete(entry, desired, collisions[0]);
					return collisions[0];
				}
				throw new Error(
					`${this.name} cannot represent another Watch at this time. Your Opnshelf Watch is preserved.`,
				);
			}
		}
		if (unconfirmedCreate(entry) && desired && !remote)
			throw new Error(
				`We couldn’t confirm whether ${this.name} created this ${desired.kind === "list" ? "List" : desired.kind === "note" ? "Note" : "Review"}. Sync will check again automatically.`,
			);
		if (previous && (desired === null || desired.kind === "watch"))
			await this.remote.write(token, previous, true);
		let createdRecord: SyncRecord | undefined;
		if (desired)
			await this.remote.write(
				token,
				{
					...desired,
					...(isListRecord(desired) || isContentRecord(desired)
						? { remoteId: remote?.remoteId }
						: remote?.remoteId
							? { remoteId: remote.remoteId }
							: {}),
				},
				false,
				remote,
				async (created) => {
					createdRecord = created;
					entry.remoteKey = created.key;
					await this.prisma.integrationEntry.update({
						select: { id: true },
						where: { id: entry.id },
						data: {
							remoteKey: created.key,
							remoteBase: json(created),
							pending: {
								direction,
								desired,
								previous: created,
								source,
							} as unknown as Prisma.InputJsonValue,
						},
					});
				},
			);
		const sourceTarget = desired ?? previous;
		if (!sourceTarget) throw new Error("Missing transfer target.");
		const target = {
			...sourceTarget,
			remoteId:
				remote?.remoteId ??
				previous?.remoteId ??
				createdRecord?.remoteId ??
				sourceTarget.remoteId,
		};
		const confirmation = applyAcceptedGaps(
			applyMappings(
				await this.remote.readForRecord(token, target),
				[entry],
				(r) => this.mappingKey(r),
			),
			// This write changed the List itself; only its gap must stay the same.
			// A readable `remote` with a gap was accepted, by the User or as harmless.
			[
				{
					...entry,
					acceptedMissingItems:
						remote?.missingItems ?? entry.acceptedMissingItems,
					acceptedListVersion: null,
				},
			],
			c.direction,
		);
		// A scoped read must never replace the full snapshot or advance its freshness.
		const refreshed = [
			...snapshot.filter((r) => !this.inReadScope(r, target, previous)),
			...confirmation,
		];
		const matches = desired
			? confirmation.filter((r) => equivalent(desired, r))
			: [];
		if (desired && matches.length !== 1)
			throw new Error(
				`${this.name} has not confirmed this write. Retry to reconcile without inventing another Watch.`,
			);
		if (!desired && previous && refreshed.some((r) => r.key === previous.key))
			throw new Error(`${this.name} has not confirmed this removal yet.`);
		await this.saveSnapshot(c, refreshed);
		await this.complete(
			entry,
			desired && isListRecord(desired) ? local : desired,
			matches[0] ?? null,
		);
		// Keep subsequent transfers' collision checks aligned with confirmed writes.
		snapshot.length = 0;
		for (const record of refreshed) snapshot.push(record);
		return matches[0] ?? null;
	}
}
