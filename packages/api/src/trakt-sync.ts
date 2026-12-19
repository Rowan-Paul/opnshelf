import type {
	SyncRecordDto,
	SyncSettingsDto,
	SyncStatusDto,
} from "./generated/types.gen";
import { integrationElapsedTime } from "./integrations";

export const TRAKT_SYNC_DIRECTIONS: {
	value: SyncSettingsDto["direction"];
	label: string;
	title: string;
	description: string;
}[] = [
	{
		value: "inbound",
		label: "Trakt → Opnshelf",
		title: "From Trakt",
		description: "Bring changes into Opnshelf",
	},
	{
		value: "outbound",
		label: "Opnshelf → Trakt",
		title: "To Trakt",
		description: "Send changes to Trakt",
	},
	{
		value: "both",
		label: "Both directions",
		title: "Both ways",
		description: "Keep both services up to date",
	},
];
export const TRAKT_SYNC_SCOPES: {
	value: SyncSettingsDto["historyScope"];
	label: string;
}[] = [
	{ value: "all", label: "All existing history and future changes" },
	{ value: "future", label: "Future changes only" },
];
export const TRAKT_SYNC_RECORDS = [
	{ value: "watches", label: "Watch history" },
	{ value: "ratings", label: "Ratings" },
	{ value: "watchlist", label: "Watchlist" },
	{ value: "favorites", label: "Favorites" },
	{ value: "lists", label: "Custom Lists" },
	{ value: "library", label: "Library" },
	{ value: "notes", label: "Notes" },
	{ value: "reviews", label: "Reviews" },
] as const;
export const TRAKT_PUBLICATION_COPY =
	"I understand that sync uses the destination’s privacy settings. Private content can become public when transferred to a public destination. Ratings and Reviews in Opnshelf are public.";
export const TRAKT_LIST_COPY =
	"Sync custom Lists, including notes and manual order. Lists with the same name may need your choice before pairing. Watchlist sync includes Trakt’s automatic removals after watching.";
export const TRAKT_FAVORITES_COPY =
	"Sync favorite movies and shows, including notes and manual order. Private Favorites cannot be sent to Trakt yet. Unsupported items and Trakt limits appear in Needs attention.";
export const TRAKT_CONTENT_COPY =
	"Sync standalone Notes, Library ownership and your Reviews. Library item notes and Box Sets stay in Opnshelf. Unsupported formats, attachments and text need your attention. Imported Reviews do not create blog mirrors or Bluesky posts. Trakt Reviews must meet its English and 200-word requirements.";
export const TRAKT_SCOPE_COPY =
	"Previously linked records catch up when re-enabled. Future changes start when the initial comparison finishes and refer to when a record is added or changed, not when you watched it.";
export function traktSettings(status: SyncStatusDto): SyncSettingsDto {
	return {
		direction: status.direction,
		watches: status.watches,
		ratings: status.ratings,
		lists: status.lists ?? false,
		watchlist: status.watchlist ?? false,
		favorites: status.favorites ?? false,
		notes: status.notes ?? false,
		library: status.library ?? false,
		reviews: status.reviews ?? false,
		contentPublicationConsent: status.contentPublicationConsent ?? false,
		listPublicationConsent: status.listPublicationConsent ?? false,
		historyScope: status.historyScope,
		publicationConsent: status.publicationConsent,
	};
}
export function traktError(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error && typeof error === "object" && "message" in error) {
		if (typeof error.message === "string") return error.message;
		if (
			Array.isArray(error.message) &&
			error.message.every((item) => typeof item === "string") &&
			error.message.length
		)
			return error.message.join(" ");
	}
	return "Could not complete this action. Try again.";
}
export function traktSyncActionLabel(status: SyncStatusDto): string {
	return status.syncState === "running"
		? "Syncing with Trakt…"
		: status.syncState === "queued"
			? "Sync queued"
			: status.syncState === "waiting"
				? "Waiting to retry"
				: "Sync now";
}

export function traktSyncStateMessage(status: SyncStatusDto): string | null {
	if (status.syncState === "running")
		return "Syncing with Trakt. You can keep using Opnshelf.";
	if (status.syncState === "queued")
		return "Your sync is queued. You can leave this page.";
	if (status.syncState === "waiting")
		return status.nextCheckAt
			? `Sync will retry automatically at ${new Date(status.nextCheckAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}.`
			: "Sync will retry automatically.";
	return null;
}

export function traktRecordTitle(
	record: SyncRecordDto | null | undefined,
): string | undefined {
	if (!record) return undefined;
	if (record.coordinatesUnknown)
		return `${record.title} · Episode (season and number unavailable)`;
	if (record.mediaType === "episode")
		return `${record.title} · S${record.season}E${record.episode}`;
	if (record.mediaType === "season")
		return `${record.title} · Season ${record.season}`;
	return record.title;
}

export function traktHistoryProgress(
	status: SyncStatusDto,
	checkedAt = Date.now(),
): {
	heading: string;
	detail: string;
	remaining?: string;
	review?: string;
	percentage?: number;
	elapsed?: string;
} | null {
	if (
		!status.configured ||
		!status.watches ||
		status.historyScope !== "all" ||
		status.direction === "outbound" ||
		!["preparing", "active"].includes(status.status)
	) {
		return null;
	}

	const { needsAttention, progress } = status;
	const remaining = status.status === "preparing" ? 0 : status.remaining;
	const counts = {
		// The server estimates progress against the known backlog, not the
		// entire Trakt history. Never show completion while work remains.
		percentage:
			remaining > 0 &&
			typeof progress === "number" &&
			Number.isFinite(progress) &&
			progress >= 0
				? Math.min(99, Math.floor(progress))
				: undefined,
		elapsed:
			remaining > 0
				? (integrationElapsedTime(status.catchUpStartedAt, checkedAt) ??
					undefined)
				: undefined,
		remaining:
			remaining > 0
				? `${remaining.toLocaleString("en")} ${remaining === 1 ? "item" : "items"} left to sync`
				: undefined,
		review:
			needsAttention > 0
				? `${needsAttention.toLocaleString("en")} ${needsAttention === 1 ? "item needs" : "items need"} attention`
				: undefined,
	};

	if (status.syncState === "waiting") {
		return {
			...counts,
			heading: "Waiting to retry",
			detail: "Sync retries automatically. You can close the app.",
		};
	}
	if (
		status.status === "preparing" ||
		(!status.lastSuccessAt && remaining === 0)
	) {
		return {
			...counts,
			heading:
				status.syncState === "queued"
					? "Trakt sync is queued"
					: "Reading Trakt history",
			detail:
				"Opnshelf compares your history before adding missing Watches. You can close the app.",
		};
	}
	if (remaining > 0) {
		return {
			...counts,
			heading: "Syncing Trakt history",
			detail: "New Watches are added from most recent to oldest.",
		};
	}
	if (
		status.syncState === "running" ||
		status.syncState === "queued" ||
		status.lastError
	) {
		return {
			...counts,
			heading: "Checking Trakt history",
			detail: "There’s no known backlog. You can keep using Opnshelf.",
		};
	}

	return {
		...counts,
		heading: needsAttention
			? "Trakt history needs review"
			: "Trakt history is caught up",
		detail: needsAttention
			? "The remaining transfers need your attention."
			: "Sync will keep checking for new activity.",
	};
}
