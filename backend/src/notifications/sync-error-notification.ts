import type { IntegrationConnection, Prisma } from "../generated/client";
import { INTEGRATION_PROVIDERS } from "../integrations/providers";
import { dbNow } from "../common/time";

/** A failed run retries within minutes; only warn once the failure persists. */
export const SYNC_ERROR_GRACE_MS = 15 * 60_000;

const PROVIDERS = INTEGRATION_PROVIDERS;

export const syncErrorWhere = {
	provider: { in: Object.keys(PROVIDERS) },
	OR: [{ status: "reconnect" }, { status: "active", lastError: { not: null } }],
};

export const syncErrorSelect = {
	id: true,
	userDid: true,
	provider: true,
	status: true,
	lastError: true,
	failingSince: true,
} as const;

// Persisted copy only carries a rate-limit marker for a classified HTTP 429.
export const SYNC_RATE_LIMIT_ERROR = "Rate limit reached. Sync will retry.";

export function isSyncRateLimitError(message?: string | null): boolean {
	return Boolean(message && /\brate limit (?:was )?reached\./i.test(message));
}

export function syncErrorNotification(
	connection: Pick<IntegrationConnection, keyof typeof syncErrorSelect>,
	now = dbNow(),
) {
	const name = PROVIDERS[connection.provider as keyof typeof PROVIDERS];
	const reconnect = connection.status === "reconnect";
	const rateLimited = !reconnect && isSyncRateLimitError(connection.lastError);
	const kind = reconnect ? "reconnect" : rateLimited ? "rate-limit" : "error";
	if (
		!name ||
		!connection.failingSince ||
		!(reconnect || (connection.status === "active" && connection.lastError)) ||
		// Reconnection never resolves itself, so it is not delayed.
		(!reconnect &&
			!rateLimited &&
			now.getTime() - connection.failingSince.getTime() < SYNC_ERROR_GRACE_MS)
	)
		return null;
	return {
		// One warning per failure episode and kind. A successful run, a new
		// connection, or a manual retry starts a new episode.
		key: `sync:${connection.id}:${connection.failingSince.toISOString()}:${kind}`,
		title: reconnect
			? `${name} Sync needs reconnecting`
			: rateLimited
				? `${name} Sync hit a rate limit`
				: `${name} Sync could not finish`,
		body: reconnect
			? `Reconnect ${name} to continue syncing. Your data is retained.`
			: rateLimited
				? `Your data is retained. Sync retries automatically. Open ${name} Sync for current status.`
				: `Your data is retained and Sync will retry automatically. Open ${name} Sync for details.`,
		path: `/integrations/${connection.provider}`,
	};
}

/** The connection id inside a key built by {@link syncErrorNotification}. */
export function syncErrorConnectionId(eventKey: string) {
	return eventKey.split(":")[1];
}

// Older workers ignore this lane during rolling deploys and rollbacks.
export const RATE_LIMIT_PENDING = "rate-limit-pending";
export const RATE_LIMIT_SENDING = "rate-limit-sending";
export async function cancelSyncRateLimitWarnings(
	db: Pick<Prisma.TransactionClient, "notificationDelivery">,
	connection: Pick<IntegrationConnection, "id" | "userDid">,
) {
	await db.notificationDelivery.updateMany({
		where: {
			userDid: connection.userDid,
			category: "SyncErrors",
			eventKey: {
				startsWith: `sync:${connection.id}:`,
				endsWith: ":rate-limit",
			},
			status: { in: [RATE_LIMIT_PENDING, RATE_LIMIT_SENDING] },
		},
		data: { status: "cancelled" },
	});
}

export function isSyncRateLimitNotification(key: string) {
	return key.endsWith(":rate-limit");
}
