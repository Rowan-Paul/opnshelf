import type { ReleaseCalendarItemDto } from "@opnshelf/api";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import {
	formatWeekDayLabel,
	formatWeekRange,
	getCalendarDateRange,
	getDisplayTitle,
	getMonthGrid,
	getReleaseEpisodeInfo,
	getReleaseUrl,
	getWeekDays,
	getWeekReleases,
	getWeekStart,
	isDateInWeek,
	MONTH_NAMES,
	transformReleasesToDateMap,
	WEEKDAY_LABELS,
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
	it("returns an empty map for no items", () => {
		expect(transformReleasesToDateMap([])).toEqual({});
	});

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
	it("keeps a Monday", () => {
		expect(getWeekStart(day("2026-09-07")).toString()).toBe("2026-09-07");
	});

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

	it("needs no padding for a 28-day month that starts on a Monday", () => {
		// February 2027 is exactly four Monday-first weeks
		expect(getMonthGrid(day("2027-02-01"))).toEqual({
			daysInMonth: 28,
			leadingEmptyCells: 0,
			trailingEmptyCells: 0,
		});
	});

	it("fills the last row to seven cells", () => {
		// June 2026 starts on a Monday, 30 days -> 2 in the last row
		expect(getMonthGrid(day("2026-06-10"))).toEqual({
			daysInMonth: 30,
			leadingEmptyCells: 0,
			trailingEmptyCells: 5,
		});
	});

	it("handles a leap-year February", () => {
		expect(getMonthGrid(day("2028-02-01")).daysInMonth).toBe(29);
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
	it("spans the first of the previous month to the last of the next", () => {
		expect(getCalendarDateRange(day("2026-03-15"))).toEqual({
			startDate: "2026-02-01",
			endDate: "2026-04-30",
		});
	});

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

describe("isDateInWeek", () => {
	it("is false without a selected week", () => {
		expect(isDateInWeek(day("2026-09-07"), null)).toBe(false);
	});

	it("includes Monday through Sunday and nothing outside", () => {
		const weekStart = day("2026-09-07");
		expect(isDateInWeek(day("2026-09-07"), weekStart)).toBe(true);
		expect(isDateInWeek(day("2026-09-13"), weekStart)).toBe(true);
		expect(isDateInWeek(day("2026-09-06"), weekStart)).toBe(false);
		expect(isDateInWeek(day("2026-09-14"), weekStart)).toBe(false);
	});
});

describe("getDisplayTitle / getReleaseUrl", () => {
	it("prefixes episodes with SxE", () => {
		expect(
			getDisplayTitle(
				release({
					releaseDate: "2026-09-10",
					title: "Pilot",
					seasonNumber: 2,
					episodeNumber: 5,
				}),
			),
		).toBe("2x5 Pilot");
	});

	it("falls back to a season prefix without an episode number", () => {
		expect(
			getDisplayTitle(
				release({
					releaseDate: "2026-09-10",
					title: "Finale",
					seasonNumber: 3,
				}),
			),
		).toBe("S3 Finale");
	});

	it("leaves movies, whole-show releases, and season-less episodes alone", () => {
		expect(
			getDisplayTitle(
				release({
					releaseDate: "2026-09-10",
					mediaType: "movie",
					releaseKind: "movie",
					title: "Dune",
					seasonNumber: 1,
					episodeNumber: 1,
				}),
			),
		).toBe("Dune");
		expect(
			getDisplayTitle(
				release({
					releaseDate: "2026-09-10",
					releaseKind: "show",
					title: "Severance",
					seasonNumber: 1,
				}),
			),
		).toBe("Severance");
		expect(
			getDisplayTitle(release({ releaseDate: "2026-09-10", title: "Loose" })),
		).toBe("Loose");
	});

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

	it("falls back to the show page when an episode lacks its numbers", () => {
		expect(
			getReleaseUrl(
				release({
					releaseDate: "2026-09-10",
					showId: "7",
					title: "Severance",
					seasonNumber: 3,
				}),
			),
		).toBe("/shows/7/severance");
	});

	it("returns a dead link when the id is missing", () => {
		expect(
			getReleaseUrl(
				release({
					releaseDate: "2026-09-10",
					mediaType: "movie",
					releaseKind: "movie",
					title: "Dune",
				}),
			),
		).toBe("#");
		expect(getReleaseUrl(release({ releaseDate: "2026-09-10" }))).toBe("#");
	});
});

describe("getWeekReleases", () => {
	it("returns nothing without a selected week", () => {
		expect(
			getWeekReleases(null, {
				"2026-09-07": [release({ releaseDate: "2026-09-07" })],
			}),
		).toEqual([]);
	});

	it("flattens the week in day order, tagging each release with its day key", () => {
		const monday = release({ releaseDate: "2026-09-07", title: "Mon" });
		const sundayA = release({ releaseDate: "2026-09-13", title: "Sun A" });
		const sundayB = release({ releaseDate: "2026-09-13", title: "Sun B" });
		const outside = release({ releaseDate: "2026-09-14", title: "Next Mon" });
		const releases = transformReleasesToDateMap([
			sundayA,
			outside,
			monday,
			sundayB,
		]);

		expect(getWeekReleases(day("2026-09-07"), releases)).toEqual([
			{ ...monday, date: "2026-09-07" },
			{ ...sundayA, date: "2026-09-13" },
			{ ...sundayB, date: "2026-09-13" },
		]);
	});

	it("keeps day and arrival order across a year boundary", () => {
		const monday = release({ releaseDate: "2026-12-28", title: "Mon" });
		const fridayA = release({ releaseDate: "2027-01-01", title: "Fri A" });
		const fridayB = release({ releaseDate: "2027-01-01", title: "Fri B" });
		const sunday = release({ releaseDate: "2027-01-03", title: "Sun" });
		const releases = transformReleasesToDateMap([
			sunday,
			fridayA,
			monday,
			fridayB,
		]);

		expect(getWeekReleases(day("2026-12-28"), releases)).toEqual([
			{ ...monday, date: "2026-12-28" },
			{ ...fridayA, date: "2027-01-01" },
			{ ...fridayB, date: "2027-01-01" },
			{ ...sunday, date: "2027-01-03" },
		]);
	});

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

describe("getWeekDays", () => {
	it("returns nothing without a selected week", () => {
		expect(getWeekDays(null, {})).toEqual([]);
	});

	it("lists seven consecutive local days with their releases and today flag", () => {
		const item = release({ releaseDate: "2026-10-22" });
		const days = getWeekDays(
			day("2026-10-19"),
			{ "2026-10-22": [item] },
			day("2026-10-25"),
		);

		expect(days.map((d) => d.dateKey)).toEqual([
			"2026-10-19",
			"2026-10-20",
			"2026-10-21",
			"2026-10-22",
			"2026-10-23",
			"2026-10-24",
			"2026-10-25",
		]);
		expect(days.map((d) => d.releases)).toEqual([
			[],
			[],
			[],
			[item],
			[],
			[],
			[],
		]);
		expect(days.map((d) => d.isToday)).toEqual([
			false,
			false,
			false,
			false,
			false,
			false,
			true,
		]);
	});

	it("marks no day when today is outside the week", () => {
		const days = getWeekDays(day("2026-09-07"), {}, day("2026-09-20"));
		expect(days.some((d) => d.isToday)).toBe(false);
	});
});

describe("formatting", () => {
	it("formats the week range from Monday to Sunday", () => {
		expect(formatWeekRange(day("2026-09-07"))).toBe("Sep 7 - Sep 13");
		expect(formatWeekRange(day("2026-08-31"))).toBe("Aug 31 - Sep 6");
	});

	it("formats an empty range without a selected week", () => {
		expect(formatWeekRange(null)).toBe("");
	});

	it("labels today and other days", () => {
		const today = day("2026-09-07");
		expect(formatWeekDayLabel(day("2026-09-07"), today)).toBe("Today");
		expect(formatWeekDayLabel(day("2026-09-08"), today)).toBe("Tue, Sep 8");
	});

	it("labels episode, season and premiere releases", () => {
		const releaseDate = "2026-10-24";
		expect(
			getReleaseEpisodeInfo(
				release({ releaseDate, seasonNumber: 1, episodeNumber: 5 }),
			),
		).toBe("S1E5");
		expect(
			getReleaseEpisodeInfo(release({ releaseDate, seasonNumber: 2 })),
		).toBe("Season 2");
		expect(
			getReleaseEpisodeInfo(release({ releaseDate, releaseKind: "show" })),
		).toBe("Season Premiere");
		expect(
			getReleaseEpisodeInfo(
				release({ releaseDate, mediaType: "movie", releaseKind: "movie" }),
			),
		).toBeUndefined();
	});

	it("exposes Monday-first weekday labels and twelve month names", () => {
		expect(WEEKDAY_LABELS[0]).toBe("Mon");
		expect(WEEKDAY_LABELS[6]).toBe("Sun");
		expect(MONTH_NAMES).toHaveLength(12);
		expect(MONTH_NAMES[day("2026-09-01").month - 1]).toBe("September");
	});
});
