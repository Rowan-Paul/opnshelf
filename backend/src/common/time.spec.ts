import {
	dbDateOf,
	epochMs,
	httpDateMs,
	isoOf,
	isTimeZone,
	yearOf,
} from "./time";

describe("time", () => {
	it("keeps three fractional digits and cuts the rest", () => {
		expect(isoOf("2026-07-04T20:15:00Z")).toBe("2026-07-04T20:15:00.000Z");
		expect(isoOf("2026-07-04T20:15:00.123456+02:00")).toBe(
			"2026-07-04T18:15:00.123Z",
		);
		// AT Protocol permits more digits than Temporal reads.
		expect(isoOf("2026-07-04T20:15:00.123456789012Z")).toBe(
			"2026-07-04T20:15:00.123Z",
		);
	});

	it("matches the milliseconds Postgres returns", () => {
		expect(dbDateOf("2026-07-04T20:15:00.123456Z").getTime()).toBe(
			epochMs("2026-07-04T20:15:00.123Z"),
		);
	});

	it("reads a date or a time without an offset as UTC", () => {
		expect(isoOf("2026-07-04")).toBe("2026-07-04T00:00:00.000Z");
		expect(isoOf("2026-07-04T20:15:00")).toBe("2026-07-04T20:15:00.000Z");
	});

	it("reports unreadable input", () => {
		for (const value of ["", "soon", "2026-02-31"]) {
			expect(epochMs(value)).toBeNaN();
			expect(() => dbDateOf(value)).toThrow(RangeError);
		}
	});

	it("reads HTTP dates apart from ISO timestamps", () => {
		const header = "Wed, 21 Oct 2026 07:28:00 GMT";
		expect(epochMs(header)).toBeNaN();
		expect(httpDateMs(header)).toBe(epochMs("2026-10-21T07:28:00Z"));
	});

	it("takes the year from the calendar day in any server timezone", () => {
		expect(yearOf("2026-01-01")).toBe(2026);
	});

	it("recognizes timezones", () => {
		expect(isTimeZone("Europe/Amsterdam")).toBe(true);
		expect(isTimeZone("Mars/Olympus")).toBe(false);
	});
});
