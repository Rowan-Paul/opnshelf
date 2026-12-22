import { createHash } from "node:crypto";
import { z } from "zod";
import { PdsWriteRateLimitException } from "../common/pds-request-error";
import { dbDateFromMs } from "../common/time";

export const LIST_ADD_RETRY_JOB = "list_add_retry";
export const LIST_ADD_RETRY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;

export const listAddRetryCoordinates = z.object({
	mediaType: z.enum(["movie", "show"]),
	mediaId: z.string().regex(/^[1-9]\d{0,14}$/),
});

export const listAddRetryData = listAddRetryCoordinates.extend({
	listRkey: z.string().min(1).max(512),
	recordKey: z.string().regex(/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/),
	attempts: z.number().int().min(0).max(MAX_ATTEMPTS),
	offerToken: z.uuid(),
});

export type ListAddRetryData = z.infer<typeof listAddRetryData>;

export function listAddRetryJobId(
	userDid: string,
	listRkey: string,
	item: z.infer<typeof listAddRetryCoordinates>,
) {
	const key = JSON.stringify([userDid, listRkey, item.mediaType, item.mediaId]);
	return `list-add:${createHash("sha256").update(key).digest("hex")}`;
}

/** Only an explicit repository quota rejection proves this write was rejected. */
export function safeListRetryAt(
	error: unknown,
	now: Date,
	createdAt: Date,
	attempts: number,
): Date | null {
	if (
		!(error instanceof PdsWriteRateLimitException) ||
		!Number.isSafeInteger(error.retrySeconds) ||
		error.retrySeconds <= 0 ||
		attempts >= MAX_ATTEMPTS
	) {
		return null;
	}
	const deadline = createdAt.getTime() + LIST_ADD_RETRY_MAX_AGE_MS;
	const eligibleAt = now.getTime() + Math.max(1000, error.retrySeconds * 1000);
	return eligibleAt < deadline ? dbDateFromMs(eligibleAt) : null;
}

export function listAddRetryExpired(createdAt: Date, now: Date): boolean {
	return now.getTime() >= createdAt.getTime() + LIST_ADD_RETRY_MAX_AGE_MS;
}
