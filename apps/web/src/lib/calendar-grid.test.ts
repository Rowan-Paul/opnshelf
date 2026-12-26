import type { ReleaseCalendarItemDto } from "@opnshelf/api";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import {
	getCalendarDateRange,
	getMonthGrid,
	getReleaseUrl,
	getWeekReleases,
	getWeekStart,
	transformReleasesToDateMap,
} from "./calendar-grid";

const day = (iso: string) => Temporal.PlainDate.from(iso);

function release(
	overrides: Partial<ReleaseCalendarItemDto> & { releaseDate: string },
): ReleaseCalendarItemDto {
	return {
		source: "watching",
		mediaType: "show",
		releaseKind: "episode",
		title: "Untitled",
		...overrides,
	};
}

describe("transformReleasesToDateMap", () => {
	it("buckets by the ISO date part and keeps arrival order within a day", () => {
		const first = release({
			releaseDate: "2026-09-10T00:00:00.000Z",
			title: "A",
		});
		const second = release({
			releaseDate: "2026-09-10T23:59:00.000Z",
			title: "B",
		});
		const other = release({ releaseDate: "2026-09-11", title: "C" });

		expect(transformReleasesToDateMap([first, other, second])).toEqual({
			"2026-09-10": [first, second],
			"2026-09-11": [other],
		});
	});
});

describe("getWeekStart", () => {
	it("moves a Sunday back to the previous Monday, not forward", () => {
		expect(getWeekStart(day("2026-09-13")).toString()).toBe("2026-09-07");
	});

	it("crosses month and year boundaries", () => {
		expect(getWeekStart(day("2026-09-02")).toString()).toBe("2026-08-31");
		expect(getWeekStart(day("2027-01-01")).toString()).toBe("2026-12-28");
	});
});

describe("getMonthGrid", () => {
	it("pads a month that starts on a Sunday with six leading cells", () => {
		// February 2026 starts on a Sunday and has 28 days
		expect(getMonthGrid(day("2026-02-15"))).toEqual({
			daysInMonth: 28,
			leadingEmptyCells: 6,
			trailingEmptyCells: 1,
		});
	});

	it("always yields a whole number of rows", () => {
		for (let month = 1; month <= 12; month++) {
			const grid = getMonthGrid(new Temporal.PlainDate(2026, month, 1));
			const cells =
				grid.leadingEmptyCells + grid.daysInMonth + grid.trailingEmptyCells;
			expect(cells % 7).toBe(0);
		}
	});
});

describe("getCalendarDateRange", () => {
	it("wraps across the year in both directions", () => {
		expect(getCalendarDateRange(day("2026-01-20"))).toEqual({
			startDate: "2025-12-01",
			endDate: "2026-02-28",
		});
		expect(getCalendarDateRange(day("2026-12-01"))).toEqual({
			startDate: "2026-11-01",
			endDate: "2027-01-31",
		});
	});
});

describe("getDisplayTitle / getReleaseUrl", () => {
	it("links movies, episodes, and shows to their detail pages", () => {
		expect(
			getReleaseUrl(
				release({
					releaseDate: "2026-09-10",
					mediaType: "movie",
					releaseKind: "movie",
					movieId: "42",
					title: "Dune: Part Three",
				}),
			),
		).toBe("/movies/42/dune-part-three");
		expect(
			getReleaseUrl(
				release({
					releaseDate: "2026-09-10",
					showId: "7",
					title: "Severance",
					seasonNumber: 3,
					episodeNumber: 1,
				}),
			),
		).toBe("/shows/7/severance/seasons/3/episodes/1");
		expect(
			getReleaseUrl(
				release({
					releaseDate: "2026-09-10",
					releaseKind: "show",
					showId: "7",
					title: "Severance",
				}),
			),
		).toBe("/shows/7/severance");
	});
});

describe("getWeekReleases", () => {
	it("covers all seven days when the week spans a month and a DST change", () => {
		// Week of Mon 2026-03-23 ends on the spring-forward Sunday 03-29
		const releases = transformReleasesToDateMap(
			["23", "24", "25", "26", "27", "28", "29"].map((d) =>
				release({ releaseDate: `2026-03-${d}`, title: d }),
			),
		);
		expect(
			getWeekReleases(day("2026-03-23"), releases).map((r) => r.date),
		).toEqual([
			"2026-03-23",
			"2026-03-24",
			"2026-03-25",
			"2026-03-26",
			"2026-03-27",
			"2026-03-28",
			"2026-03-29",
		]);

		// Week of Mon 2026-08-31 runs into September
		const spill = transformReleasesToDateMap([
			release({ releaseDate: "2026-08-31" }),
			release({ releaseDate: "2026-09-06" }),
		]);
		expect(
			getWeekReleases(day("2026-08-31"), spill).map((r) => r.date),
		).toEqual(["2026-08-31", "2026-09-06"]);
	});
});
