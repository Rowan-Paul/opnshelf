import { Temporal } from "temporal-polyfill";
import {
	integrationApiControllerAction,
	integrationApiControllerConfigure,
	integrationApiControllerConnect,
	integrationApiControllerIssues,
	integrationApiControllerMatches,
	integrationApiControllerResolve,
	integrationApiControllerStatus,
} from "./generated/sdk.gen";
import type {
	IntegrationIssueDto,
	IntegrationIssuesDto,
	IntegrationMatchCandidateDto,
	IntegrationResolveDto,
	SyncActionDto,
	SyncSettingsDto,
	SyncStatusDto,
} from "./generated/types.gen";
import { getHttpStatus } from "./http-errors";
import { epochMs, formatInstant, nowMs } from "./time";

export type IntegrationId = "trakt" | "popfeed" | "bingers";
export type IntegrationRecordType =
	| "watches"
	| "ratings"
	| "watchlist"
	| "favorites"
	| "lists"
	| "library"
	| "notes"
	| "reviews";
export type IntegrationDirection = SyncSettingsDto["direction"];

export type IntegrationApi = {
	status(signal?: AbortSignal): Promise<SyncStatusDto>;
	/** OAuth Integrations return a URL to open; repository Integrations connect in place. */
	connect(options: {
		platform: "web" | "mobile";
		returnTo?: "onboarding";
	}): Promise<{ url?: string; returnUrl?: string }>;
	configure(settings: SyncSettingsDto): Promise<SyncStatusDto>;
	action(action: SyncActionDto["action"]): Promise<SyncStatusDto>;
	issues(
		query: { view: "attention" | "ignored"; page: number; pageSize: number },
		signal?: AbortSignal,
	): Promise<IntegrationIssuesDto>;
	resolve(id: string, choice: IntegrationResolveDto): Promise<SyncStatusDto>;
	matches(
		id: string,
		query: string,
		signal?: AbortSignal,
	): Promise<IntegrationMatchCandidateDto[]>;
};

export type IntegrationDefinition = {
	id: IntegrationId;
	name: string;
	/** One line for the Integrations list and the management page. */
	summary: string;
	records: readonly IntegrationRecordType[];
	directions: readonly IntegrationDirection[];
	connect: "oauth" | "repository";
	/** How often the server reads the provider, shown under the last check. */
	checkCopy: string;
	/** Shown when only some directions exist yet. */
	directionNote?: string;
	/**
	 * The External Integration Access (ADR 0030) needed before Opnshelf may
	 * write this provider's records. Absent when the provider's sign-in grants it.
	 */
	writeGrant?: "popfeed";
	api: IntegrationApi;
};

export const INTEGRATION_RECORDS: {
	value: IntegrationRecordType;
	label: string;
}[] = [
	{ value: "watches", label: "Watch history" },
	{ value: "ratings", label: "Ratings" },
	{ value: "watchlist", label: "Watchlist" },
	{ value: "favorites", label: "Favorites" },
	{ value: "lists", label: "Custom Lists" },
	{ value: "library", label: "Library" },
	{ value: "notes", label: "Notes" },
	{ value: "reviews", label: "Reviews" },
];

/** Every Integration answers the same requests under /integrations/{id}. */
function integrationApi(provider: IntegrationId): IntegrationApi {
	const path = { provider };
	return {
		status: async (signal) =>
			(
				await integrationApiControllerStatus({
					path,
					signal,
					throwOnError: true,
				})
			).data,
		connect: async (body) =>
			(
				await integrationApiControllerConnect({
					path,
					body,
					throwOnError: true,
				})
			).data,
		configure: async (body) =>
			(
				await integrationApiControllerConfigure({
					path,
					body,
					throwOnError: true,
				})
			).data,
		action: async (action) =>
			(
				await integrationApiControllerAction({
					path,
					body: { action },
					throwOnError: true,
				})
			).data,
		issues: async (query, signal) =>
			(
				await integrationApiControllerIssues({
					path,
					query,
					signal,
					throwOnError: true,
				})
			).data,
		resolve: async (id, body) =>
			(
				await integrationApiControllerResolve({
					path: { ...path, id },
					body,
					throwOnError: true,
				})
			).data,
		matches: async (id, q, signal) =>
			(
				await integrationApiControllerMatches({
					path: { ...path, id },
					query: { q },
					signal,
					throwOnError: true,
				})
			).data,
	};
}

const trakt: IntegrationDefinition = {
	id: "trakt",
	name: "Trakt",
	summary:
		"Keep your Watch history, Ratings, Lists, Favorites, Notes, Library and Reviews in sync with Trakt.",
	records: [
		"watches",
		"ratings",
		"watchlist",
		"favorites",
		"lists",
		"library",
		"notes",
		"reviews",
	],
	directions: ["inbound", "outbound", "both"],
	connect: "oauth",
	checkCopy:
		"Trakt is checked about every 15 minutes; rate limits can delay transfers.",
	api: integrationApi("trakt"),
};

const popfeed: IntegrationDefinition = {
	id: "popfeed",
	name: "Popfeed",
	summary:
		"Keep your Watches, Ratings, Reviews, Lists and watchlist in sync with Popfeed.",
	records: ["watches", "ratings", "watchlist", "lists", "reviews"],
	directions: ["inbound", "outbound", "both"],
	connect: "repository",
	checkCopy: "Popfeed is checked about every 15 minutes.",
	writeGrant: "popfeed",
	api: integrationApi("popfeed"),
};

const bingers: IntegrationDefinition = {
	id: "bingers",
	name: "Bingers",
	summary:
		"Bring movie Watches and Ratings from Bingers into Opnshelf. Requires a Legend or Icon subscription; the API is in beta.",
	records: ["watches", "ratings"],
	directions: ["inbound"],
	connect: "oauth",
	checkCopy: "Bingers is checked about every 15 minutes.",
	directionNote:
		"Incoming only. Movie Watches with one dated viewing and movie Ratings can be transferred. Rewatches and episodes stay in Needs attention.",
	api: integrationApi("bingers"),
};

export const TRAKT_INTEGRATION = trakt;
export const POPFEED_INTEGRATION = popfeed;
export const BINGERS_INTEGRATION = bingers;
export const INTEGRATIONS: readonly IntegrationDefinition[] = [
	trakt,
	popfeed,
	bingers,
];

/**
 * The Integration as the server describes it. Its status says which record
 * types and directions it supports and how it connects; the definition above
 * only stands in until a status has loaded.
 */
export function withCapabilities<T extends IntegrationDefinition>(
	integration: T,
	status: Pick<SyncStatusDto, "capabilities"> | undefined,
): T {
	const capabilities = status?.capabilities;
	if (!capabilities) return integration;
	return {
		...integration,
		records: capabilities.records,
		directions: capabilities.directions,
		connect: capabilities.connect,
	};
}

export function findIntegration(
	id: string | undefined,
): IntegrationDefinition | undefined {
	return INTEGRATIONS.find((integration) => integration.id === id);
}

/** Query and mutation keys stay per Integration, e.g. ["trakt-sync"]. */
export function integrationKey(integration: Pick<IntegrationDefinition, "id">) {
	return [`${integration.id}-sync`] as const;
}

export function integrationDirections(
	integration: Pick<IntegrationDefinition, "name" | "directions">,
) {
	const { name } = integration;
	return [
		{
			value: "inbound" as const,
			label: `${name} → Opnshelf`,
			title: `From ${name}`,
			description: "Bring changes into Opnshelf",
		},
		{
			value: "outbound" as const,
			label: `Opnshelf → ${name}`,
			title: `To ${name}`,
			description: `Send changes to ${name}`,
		},
		{
			value: "both" as const,
			label: "Both directions",
			title: "Both ways",
			description: "Keep both services up to date",
		},
	].filter((choice) => integration.directions.includes(choice.value));
}

export function integrationRecords(
	integration: Pick<IntegrationDefinition, "records">,
) {
	return INTEGRATION_RECORDS.filter(({ value }) =>
		integration.records.includes(value),
	);
}

export function canApplyWatchDateChoiceToAll(
	item: Pick<IntegrationIssueDto, "kind" | "issue" | "opnshelf" | "remote">,
	action: IntegrationResolveDto["action"],
) {
	return (
		item.kind === "watch" &&
		item.issue === "Choose which watch date to keep." &&
		Boolean(item.opnshelf && item.remote) &&
		(action === "remote" || action === "opnshelf")
	);
}

export const BULK_IGNORE_WARNING =
	"All items in Needs attention will stop syncing and move to Ignored. You can restore them from View ignored.";

export const BULK_WATCH_DATE_WARNING =
	"This replaces the other service’s Watch dates for all Watch date conflicts. Check that you trust the dates on the service you chose.";

export const BULK_RATING_WARNING =
	"This replaces the other service’s Rating for every Rating conflict.";

export function integrationResolutionLabel(
	action: IntegrationResolveDto["action"],
	sourceExists: boolean,
	name: string,
) {
	if (action !== "remote" && action !== "opnshelf") return action;
	return `Use ${action === "remote" ? name : "Opnshelf"}${sourceExists ? " (keep or restore this version)" : " (delete the other version)"}`;
}

export function acceptMissingItemsLabel(missingItems: number) {
	return missingItems === 1
		? "Sync without the missing item"
		: `Sync without the ${missingItems} missing items`;
}

export function acceptMissingItemsCopy(missingItems: number, name: string) {
	return `${name} counts ${missingItems === 1 ? "one more item" : `${missingItems} more items`} in this List than it returns, and doesn’t say which. This List will sync with the items ${name} does return. If the number of missing items changes, it comes back to Needs attention.`;
}

/** Older servers omit structured recovery fields; keep uncertain writes safe during rollout. */
export function integrationIssueRecovery(
	item: IntegrationIssueDto,
): "verify" | "choose" | "retry" {
	if (item.recovery) return item.recovery;
	if (/outcome of creating .* is unknown/i.test(item.issue)) return "verify";
	return item.opnshelf && item.remote ? "choose" : "retry";
}

export function integrationErrorMessage(
	sync:
		| (Pick<SyncStatusDto, "status"> &
				Partial<
					Pick<SyncStatusDto, "lastError" | "needsAttention" | "rateLimited">
				>)
		| undefined,
	name: string,
): string | null {
	if (!sync || sync.status === "disconnected") return null;
	if (sync.rateLimited)
		return `${name} sync hit a rate limit · Retries automatically`;
	if (sync.lastError) return `${name} sync error`;
	if (sync.needsAttention) return `${name} sync needs attention`;
	return null;
}

export function integrationCatchUpMessage(
	sync:
		| (Pick<SyncStatusDto, "status" | "remaining" | "progress"> &
				Partial<
					Pick<SyncStatusDto, "lastError" | "needsAttention" | "rateLimited">
				>)
		| undefined,
	name: string,
): string | null {
	const error = integrationErrorMessage(sync, name);
	if (error) return error;
	if (sync?.status === "preparing") return `Comparing with ${name}`;
	if (sync?.status === "active" && sync.remaining > 0)
		return `Syncing with ${name}${sync.progress !== undefined ? ` — ${sync.progress}%` : ""}`;
	return null;
}

const TRAKT_IMPORT_BANNER_THRESHOLD = 500;

function integrationRetryTime(status: SyncStatusDto | undefined, now: number) {
	if (status?.syncState !== "waiting" || !status.nextCheckAt) return null;
	const next = epochMs(status.nextCheckAt);
	if (!Number.isFinite(next) || next <= now) return null;
	const zone = Temporal.Now.timeZoneId();
	const dayOf = (milliseconds: number) =>
		Temporal.Instant.fromEpochMilliseconds(milliseconds)
			.toZonedDateTimeISO(zone)
			.toPlainDate();
	const today = dayOf(next).equals(dayOf(now));
	return formatInstant(next, [], {
		...(!today && { month: "short", day: "numeric" }),
		hour: "numeric",
		minute: "2-digit",
	});
}

export function integrationElapsedTime(start: string | undefined, now: number) {
	if (!start) return null;
	const minutes = Math.floor((now - epochMs(start)) / 60_000);
	if (!Number.isFinite(minutes) || minutes < 0) return null;
	if (!minutes) return "<1 min elapsed";
	const hours = Math.floor(minutes / 60);
	const remainder = minutes % 60;
	return hours
		? `${hours}h${remainder ? ` ${remainder}m` : ""} elapsed`
		: `${minutes} min elapsed`;
}

/**
 * The one Integration the site-wide banner reports, given a status per entry
 * of INTEGRATIONS: the first that needs the User, otherwise the first that is
 * still catching up.
 */
export function integrationBanner(
	statuses: readonly (SyncStatusDto | undefined)[],
	checkedAt = nowMs(),
	wallNow = checkedAt,
): {
	integration: IntegrationDefinition;
	message: string;
	error: boolean;
} | null {
	const rows = INTEGRATIONS.flatMap((integration, index) => {
		const sync = statuses[index];
		const retryTime = integrationRetryTime(sync, wallNow);
		const retryLabel = retryTime ? `Retry scheduled for ${retryTime}` : null;
		const alert =
			sync?.rateLimited && retryLabel && sync.status !== "disconnected"
				? `${integration.name} sync hit a rate limit · ${retryLabel}`
				: integrationErrorMessage(sync, integration.name);
		if (
			integration.id === "trakt" &&
			sync?.configured &&
			sync.watches &&
			sync.historyScope === "all" &&
			sync.direction !== "outbound" &&
			(sync.status === "active" || sync.status === "preparing")
		) {
			const large =
				sync.status === "active" &&
				sync.remaining > 0 &&
				Math.max(sync.catchUpTotal ?? 0, sync.remaining) >
					TRAKT_IMPORT_BANNER_THRESHOLD;
			if (large) {
				const retrying = sync.syncState === "waiting";
				const failed = !retrying && Boolean(sync.lastError);
				const hasIssues = sync.needsAttention > 0;
				const phase = sync.rateLimited
					? `hit a rate limit · ${retryLabel ?? "Retries automatically"}`
					: retrying
						? `waiting to retry${retryLabel ? ` · ${retryLabel}` : ""}`
						: "in progress";
				const elapsed =
					!retrying && !sync.rateLimited && !failed
						? integrationElapsedTime(sync.catchUpStartedAt, checkedAt)
						: null;
				const itemsLeft =
					sync.remaining === 1
						? "1 item left"
						: `${sync.remaining.toLocaleString("en")} items left`;
				const attention =
					failed && !sync.rateLimited
						? " · Sync error"
						: hasIssues
							? ` · ${sync.needsAttention.toLocaleString("en")} ${sync.needsAttention === 1 ? "item needs" : "items need"} attention`
							: "";
				return [
					{
						integration,
						message: `Trakt import ${phase} · ${itemsLeft}${elapsed ? ` · ${elapsed}` : ""}${attention}`,
						error: Boolean(sync.rateLimited) || failed,
					},
				];
			}
			return alert ? [{ integration, message: alert, error: true }] : [];
		}
		const message =
			(sync?.rateLimited ? alert : null) ??
			integrationCatchUpMessage(sync, integration.name);
		return message ? [{ integration, message, error: Boolean(alert) }] : [];
	});
	return (
		rows.find(
			(row) => statuses[INTEGRATIONS.indexOf(row.integration)]?.rateLimited,
		) ??
		rows.find((row) => row.error) ??
		rows[0] ??
		null
	);
}

export function integrationActionLabel(
	status: SyncStatusDto,
	name: string,
): string {
	return status.syncState === "running"
		? `Syncing with ${name}…`
		: status.syncState === "queued"
			? "Sync queued"
			: status.syncState === "waiting"
				? "Waiting to retry"
				: "Sync now";
}

export function integrationStateMessage(
	status: SyncStatusDto,
	name: string,
): string | null {
	if (status.syncState === "running")
		return `Syncing with ${name}. You can keep using Opnshelf.`;
	if (status.syncState === "queued")
		return "Your sync is queued. You can leave this page.";
	if (status.syncState === "waiting")
		return status.nextCheckAt
			? `Sync will retry automatically at ${formatInstant(status.nextCheckAt, [], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}.`
			: "Sync will retry automatically.";
	return null;
}

export function integrationUnconfirmedChoiceCopy(name: string) {
	return `Check your ${name} account first. If this item is missing, choosing Opnshelf sends the current version to ${name} once, even if sync is now inbound. Choosing ${name} deletes the Opnshelf version. An earlier request could still complete and create a duplicate.`;
}
export function integrationMissingConfirmation(name: string) {
	return `I checked ${name} and confirmed this item is missing.`;
}

export function integrationConnectionStatus(
	integration: Pick<IntegrationDefinition, "connect">,
	status: Pick<SyncStatusDto, "status" | "lastError" | "rateLimited">,
	needsSetup: boolean,
): { label: string; tone: "success" | "warning" | "muted" } {
	if (needsSetup)
		return {
			label: "Choose what to sync to finish setting up.",
			tone: "muted",
		};
	const troubled = Boolean(status.lastError || status.rateLimited);
	switch (status.status) {
		case "preparing":
			return {
				label: "Comparing your history. You can leave this screen.",
				tone: troubled ? "warning" : "success",
			};
		case "active":
			return { label: "Sync is on", tone: troubled ? "warning" : "success" };
		case "paused":
			return { label: "Sync is paused", tone: "muted" };
		case "reconnect":
			return { label: "Reconnect to continue", tone: "warning" };
		default:
			return {
				label:
					integration.connect === "oauth"
						? "No account connected"
						: "Not set up yet",
				tone: "muted",
			};
	}
}

export function integrationStatusLabel(status: SyncStatusDto | undefined) {
	if (!status || status.status === "disconnected") return "Not connected";
	if (status.status === "reconnect") return "Reconnect to continue";
	if (status.rateLimited) return "Rate limit reached";
	if (status.lastError) return "Sync error";
	if (status.needsAttention) return "Needs attention";
	if (status.status === "preparing") return "Comparing your history";
	if (status.status === "active") return "Sync is on";
	return status.lastSuccessAt ? "Paused" : "Not set up yet";
}

/** Why a write grant is needed, shown before the User is sent to authorize it. */
export function integrationWriteGrantCopy(name: string) {
	return `Sending changes to ${name} needs permission to create and update your ${name} records. Your account asks you to approve it. Other devices then need to sign in again.`;
}

/**
 * Words for connecting and stopping an Integration. An OAuth provider has an
 * account to connect; a repository provider such as Popfeed only has a sync to
 * set up or turn off, because its records are already the User's own.
 */
export function integrationConnectionCopy(
	integration: Pick<IntegrationDefinition, "name" | "connect">,
	username?: string,
) {
	const { name } = integration;
	if (integration.connect === "oauth")
		return {
			heading: username ? `@${username}` : `Connect your ${name} account`,
			handle: undefined,
			start: `Connect ${name}`,
			starting: `Opening ${name}…`,
			stop: "Disconnect",
			stopTitle: `Disconnect ${name}?`,
			stopBody:
				"Disconnecting stops sync and revokes access. Transferred records remain on both services. Reconnecting this account catches up previously linked records.",
			stopConfirm: "Confirm disconnect",
		};
	return {
		heading: `Your ${name} records`,
		handle: username ? `@${username}` : undefined,
		start: `Set up ${name} Sync`,
		starting: "Setting up…",
		stop: `Turn off ${name} Sync`,
		stopTitle: `Turn off ${name} Sync?`,
		stopBody: `Sync stops. Records already transferred stay in Opnshelf and on ${name}. Turning it back on catches up previously linked records.`,
		stopConfirm: `Turn off ${name} Sync`,
	};
}

/**
 * Whether an Integration is bringing the User's Watches into Opnshelf, so
 * onboarding can skip asking which titles they have watched.
 */
export function bringsIntegrationWatches(
	sync: Pick<SyncStatusDto, "status" | "direction" | "watches"> | undefined,
): boolean {
	return Boolean(
		sync &&
			(sync.status === "active" || sync.status === "preparing") &&
			sync.watches &&
			sync.direction !== "outbound",
	);
}

/** "Trakt, Popfeed, and Bingers", so copy never lists Integrations by hand. */
export function integrationNames(
	conjunction: "and" | "or" = "and",
	integrations: readonly Pick<IntegrationDefinition, "name">[] = INTEGRATIONS,
) {
	const names = integrations.map(({ name }) => name);
	return names.length < 3
		? names.join(` ${conjunction} `)
		: `${names.slice(0, -1).join(", ")}, ${conjunction} ${names.at(-1)}`;
}

/** What account deletion does to sync; only some Integrations receive records. */
export function accountDeletionSyncCopy() {
	const receiving = INTEGRATIONS.filter((integration) =>
		integration.directions.some((direction) => direction !== "inbound"),
	);
	return `${integrationNames()} Sync stop; records already sent to ${integrationNames("or", receiving)} remain there.`;
}

export function onboardingIntegrationsCopy(
	integrations: readonly Pick<IntegrationDefinition, "name">[] = INTEGRATIONS,
) {
	const either = integrationNames("or", integrations);
	return {
		title: `Already on ${either}?`,
		body: "Bring your history over and keep it in step. You choose what moves and in which direction, and confirm before anything transfers.",
		later: "You can change this later in Settings.",
	};
}

/**
 * What an Integration's onboarding row offers next. Connecting an OAuth
 * provider leaves the app; setting up a repository provider happens in place.
 */
export function onboardingIntegrationAction(
	integration: Pick<IntegrationDefinition, "name" | "connect">,
	status: SyncStatusDto,
):
	| { kind: "unavailable" }
	| { kind: "on" }
	| {
			kind: "connect";
			label: string;
			accessibilityLabel: string;
			pending: string;
	  }
	| { kind: "choose"; label: string; accessibilityLabel: string } {
	if (!status.configured) return { kind: "unavailable" };
	if (status.status === "active" || status.status === "preparing")
		return { kind: "on" };
	// Every row says the same short "Set up", so the buttons line up; the row
	// names the Integration and the accessibility label repeats it.
	const { name } = integration;
	if (status.status === "disconnected" || status.status === "reconnect") {
		const reconnect = status.status === "reconnect";
		return {
			kind: "connect",
			label: reconnect ? "Reconnect" : "Set up",
			accessibilityLabel: `${reconnect ? "Reconnect" : "Set up"} ${name} Sync`,
			pending: integration.connect === "oauth" ? "Opening…" : "Setting up…",
		};
	}
	return {
		kind: "choose",
		label: "Set up",
		accessibilityLabel: `Choose what to sync with ${name}`,
	};
}

/** Only a failed lease claim is safe to retry: no settings have been written. */
export function isIntegrationSyncBusy(error: unknown): boolean {
	return (
		getHttpStatus(error) === 409 &&
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		error.code === "SYNC_BUSY"
	);
}

export type IntegrationChoice = { id: string; body: IntegrationResolveDto };

export function integrationChoiceState(
	choices: {
		status: string;
		variables?: IntegrationChoice;
		data?: number;
		error?: unknown;
		failureReason?: unknown;
	}[],
	item: IntegrationIssueDto,
	refreshedAt: number,
): { progress: string | null; error: unknown } {
	const own = choices.filter(({ variables }) => variables?.id === item.id);
	const relevant = choices.filter(({ variables }) => {
		if (!variables) return false;
		const { id, body } = variables;
		return (
			id === item.id ||
			(!item.ignored &&
				((body.allRatings &&
					item.kind === "rating" &&
					item.issue ===
						"Both services have different Ratings. Choose which to use.") ||
					(body.applyToAll &&
						(body.action === "ignore" ||
							canApplyWatchDateChoiceToAll(item, body.action)))))
		);
	});
	const pending = relevant.filter(({ status }) => status === "pending").at(-1);
	if (pending)
		return {
			progress: isIntegrationSyncBusy(pending.failureReason)
				? "Waiting for the current sync to finish…"
				: "Saving…",
			error: null,
		};
	if (
		relevant.some(
			({ status, data }) => status === "success" && refreshedAt < (data ?? 0),
		)
	)
		return { progress: "Saved. Refreshing items…", error: null };
	const last = own.at(-1);
	return { progress: null, error: last?.status === "error" ? last.error : null };
}

/** Retries a request the sync lease rejected (SYNC_BUSY) with thirty two-second
 * waits. The lease is claimed before any work, so a busy response changed nothing.
 * Other failures retain the normal mutation error flow. */
export const integrationSyncBusyRetry = {
	retry: (failureCount: number, error: unknown) =>
		failureCount < 30 && isIntegrationSyncBusy(error),
	retryDelay: 2000,
};
