import { describe, expect, it } from "vitest";
import { PdsWriteRateLimitException } from "../common/pds-request-error";
import {
	listAddRetryData,
	listAddRetryExpired,
	listAddRetryJobId,
	safeListRetryAt,
} from "./list-add-retry-policy";

describe("List add retry eligibility", () => {
	const now = new Date("2026-12-06T20:00:00.000Z");
	it("honors the explicit PDS cooldown for a rejected write", () => {
		expect(
			safeListRetryAt(new PdsWriteRateLimitException(900), now, now, 0),
		).toEqual(new Date("2026-12-06T20:15:00.000Z"));
	});
	it.each([
		{ status: 429 },
		{ statusCode: 503 },
		new Error("UND_ERR_SOCKET error"),
		new PdsWriteRateLimitException(0),
		new PdsWriteRateLimitException(Number.MAX_SAFE_INTEGER),
	])("does not queue an ambiguous or excessive delay: %s", (error) => {
		expect(safeListRetryAt(error, now, now, 0)).toBeNull();
	});
	it("bounds retries and expiration without shortening a cooldown", () => {
		const latest = new Date("2026-12-07T19:58:00.000Z");
		expect(
			safeListRetryAt(new PdsWriteRateLimitException(120), latest, now, 1),
		).toBeNull();
		expect(
			safeListRetryAt(new PdsWriteRateLimitException(100), now, now, 3),
		).toBeNull();
		expect(listAddRetryExpired(now, new Date("2026-12-07T20:00:00.000Z"))).toBe(
			true,
		);
	});
	it("deduplicates only the same account, List and item", () => {
		const a = { mediaType: "movie", mediaId: "128" } as const;
		const key = listAddRetryJobId("did:plc:a", "list", a);
		expect(key).toBe(listAddRetryJobId("did:plc:a", "list", a));
		expect(key).not.toBe(listAddRetryJobId("did:plc:b", "list", a));
		expect(key).not.toBe(listAddRetryJobId("did:plc:a", "other", a));
		expect(key).not.toBe(
			listAddRetryJobId("did:plc:a", "list", { ...a, mediaType: "show" }),
		);
		expect(
			listAddRetryData.safeParse({
				...a,
				listRkey: "x",
				recordKey: "3kjlgnsp4dx2w",
				offerToken: "0ca1c06f-a9f9-4ce8-92c7-aa9aa390768c",
				attempts: 0,
			}).success,
		).toBe(true);
		expect(
			listAddRetryData.safeParse({
				...a,
				listRkey: "x",
				recordKey: "unsafe key",
				attempts: 0,
			}).success,
		).toBe(false);
	});
});
