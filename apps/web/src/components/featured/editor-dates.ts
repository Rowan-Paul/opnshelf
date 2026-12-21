import { isoFromMs, nowMs } from "@opnshelf/api/time";
import { isoAsDatetimeLocal } from "#/lib/date-utils";

export function featuredExpiryInput(iso: string, timezone: string): string {
	return isoAsDatetimeLocal(iso, timezone);
}
export function defaultFeaturedExpiry(): string {
	return isoFromMs(nowMs() + 7 * 24 * 60 * 60 * 1000);
}
