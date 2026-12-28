import {
	epochMs,
	formatInstant,
	isoFromMs,
	nowIso,
	yearOf,
} from "@opnshelf/api/time";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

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

it("builds one formatter per locale and set of options", () => {
	const construct = vi.spyOn(Intl, "DateTimeFormat");
	const format = (locale: string, options: Intl.DateTimeFormatOptions) =>
		formatInstant("2026-07-04T18:05:00Z", locale, {
			hour: "numeric",
			minute: "2-digit",
			timeZone: "UTC",
			...options,
		}).replace(/\s/g, " ");
	const all = () => [
		format("en-US", {}),
		format("en-US", { hour12: false }),
		format("en-US", { hourCycle: "h23" }),
		format("en-US", { timeZone: "Asia/Tokyo" }),
		format("en-US", { month: "long" }),
		format("de-DE", {}),
	];
	const expected = [
		"6:05 PM",
		"18:05",
		"18:05",
		"3:05 AM",
		"July at 6:05 PM",
		"18:05",
	];
	expect(all()).toEqual(expected);
	construct.mockClear();
	expect(all()).toEqual(expected);
	expect(construct).not.toHaveBeenCalled();
});

it("follows the device when its timezone changes", async () => {
	const options = { hour: "2-digit", hourCycle: "h23" } as const;
	const format = () => formatInstant("2026-07-04T18:00:00Z", "en-GB", options);
	vi.stubEnv("TZ", "UTC");
	await Promise.resolve();
	expect(format()).toBe("18");
	vi.stubEnv("TZ", "Asia/Tokyo");
	await Promise.resolve();
	expect(format()).toBe("03");
});

it("keeps a limited number of formatters", () => {
	const format = (day: number) =>
		formatInstant("2026-07-04T18:00:00Z", `en-u-nu-latn-x-${day}`, {
			timeZone: "UTC",
			year: "numeric",
		});
	format(0);
	for (let day = 1; day <= 50; day++) format(day);
	const construct = vi.spyOn(Intl, "DateTimeFormat");
	expect(format(50)).toBe("2026");
	expect(construct).not.toHaveBeenCalled();
	expect(format(0)).toBe("2026");
	expect(construct).toHaveBeenCalledOnce();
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
