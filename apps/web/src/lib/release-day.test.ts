import { formatRelativeReleaseDay, formatReleaseDay } from "@opnshelf/api";
import { afterEach, describe, expect, it, vi } from "vitest";

const originalTZ = process.env.TZ;

afterEach(() => {
	vi.useRealTimers();
	if (originalTZ === undefined) delete process.env.TZ;
	else process.env.TZ = originalTZ;
});

describe("release days", () => {
	// Midnight UTC is still the previous day in Los Angeles; by the evening there,
	// UTC has moved on to the next. Neither may change the viewer's calendar day.
	it.each([
		["America/Los_Angeles", "2026-06-26T03:00:00Z"],
		["Europe/Amsterdam", "2026-06-25T10:00:00Z"],
		["Pacific/Auckland", "2026-06-24T13:00:00Z"],
	])("reads a release on 25 June as today in %s", (zone, now) => {
		process.env.TZ = zone;
		vi.useFakeTimers({ now: new Date(now) });
		expect(formatReleaseDay("2026-06-25", "en-US")).toBe("Jun 25");
		expect(formatRelativeReleaseDay("2026-06-25")).toBe("Today");
		expect(formatRelativeReleaseDay("2026-06-26")).toBe("Tomorrow");
		expect(formatRelativeReleaseDay("2026-06-24")).toBeUndefined();
	});
});
