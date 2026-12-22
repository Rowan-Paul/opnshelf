import {
	epochMs,
	formatInstant,
	isoFromMs,
	nowIso,
	yearOf,
} from "@opnshelf/api/time";
import { expect, it } from "vitest";

it("writes timestamps with three fractional digits", () => {
	expect(isoFromMs(0)).toBe("1970-01-01T00:00:00.000Z");
	expect(nowIso()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

it("formats a timestamp in a timezone, and nothing for unreadable input", () => {
	const options = {
		dateStyle: "medium",
		timeZone: "America/New_York",
	} as const;
	expect(formatInstant("2026-07-04T02:00:00Z", "en-US", options)).toBe(
		"Jul 3, 2026",
	);
	expect(formatInstant(epochMs("2026-07-04T02:00:00Z"), "en-US", options)).toBe(
		"Jul 3, 2026",
	);
	expect(formatInstant("soon", "en-US", options)).toBe("");
});

it("reads the year from the calendar day, not the reader's timezone", () => {
	expect(yearOf("2026-01-01")).toBe(2026);
	expect(yearOf("")).toBeUndefined();
	expect(yearOf(undefined)).toBeUndefined();
});

it("reads more fractional digits than Temporal does, like Backend", () => {
	expect(epochMs("2026-07-04T20:15:00.123456789123Z")).toBe(
		epochMs("2026-07-04T20:15:00.123Z"),
	);
});
