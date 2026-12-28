import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "./relative-time";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 24 * 60 * 60_000;

// Exercise the shared formatter through this client’s existing import path.
describe("formatRelativeTime", () => {
	it("rounds to the nearest unit rather than truncating", () => {
		// 48 days is nearer two months than one; truncating read "1 month ago"
		// on Mobile while Web said "2 months ago" for the same list.
		expect(formatRelativeTime(ago(48 * DAY))).toBe("2 months ago");
		expect(formatRelativeTime(ago(40 * DAY))).toBe("1 month ago");
	});
});
