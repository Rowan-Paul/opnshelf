import type { ReleaseCalendarItemDto } from "@opnshelf/api";
import { Temporal } from "temporal-polyfill";
import { buildEpisodeUrl, buildMovieUrl, buildShowUrl } from "./url-utils";

/**
 * Pure date bucketing and grid maths for the Release Calendar route. Every
 * function here works on `Temporal.PlainDate`: a release is a calendar day, not
 * an instant, so no time zone is involved. Nothing touches React or the network.
 */

export type ReleasesByDate = Record<string, ReleaseCalendarItemDto[]>;

export type DatedRelease = ReleaseCalendarItemDto & { date: string };

export type CalendarWeekDay = {
	date: Temporal.PlainDate;
	dateKey: string;
	releases: ReleaseCalendarItemDto[];
	isToday: boolean;
};

export const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;

export const WEEKDAY_LABELS = [
	"Mon",
	"Tue",
	"Wed",
	"Thu",
	"Fri",
	"Sat",
	"Sun",
] as const;

/** Group API items by the calendar day of their ISO release date. */
export function transformReleasesToDateMap(
	items: ReleaseCalendarItemDto[],
): ReleasesByDate {
	const releasesByDate: ReleasesByDate = {};

	for (const item of items) {
		const dateKey = item.releaseDate.split("T")[0]; // Extract YYYY-MM-DD from ISO date
		if (!releasesByDate[dateKey]) {
			releasesByDate[dateKey] = [];
		}
		releasesByDate[dateKey].push(item);
	}

	return releasesByDate;
}

/** The Monday that starts the week containing `date`. */
export function getWeekStart(date: Temporal.PlainDate): Temporal.PlainDate {
	return date.subtract({ days: date.dayOfWeek - 1 });
}

/**
 * The API window for a visible month: first day of the previous month through
 * the last day of the next month, as ISO date strings.
 */
export function getCalendarDateRange(currentDate: Temporal.PlainDate): {
	startDate: string;
	endDate: string;
} {
	const monthStart = currentDate.with({ day: 1 });
	return {
		startDate: monthStart.subtract({ months: 1 }).toString(),
		endDate: monthStart.add({ months: 2 }).subtract({ days: 1 }).toString(),
	};
}

/** Cell counts for a Monday-first month grid. */
export function getMonthGrid(currentDate: Temporal.PlainDate): {
	daysInMonth: number;
	leadingEmptyCells: number;
	trailingEmptyCells: number;
} {
	const { daysInMonth } = currentDate;
	const leadingEmptyCells = currentDate.with({ day: 1 }).dayOfWeek - 1;
	const trailingEmptyCells = (7 - ((leadingEmptyCells + daysInMonth) % 7)) % 7;

	return { daysInMonth, leadingEmptyCells, trailingEmptyCells };
}

/** Whether `date` falls in the Monday-first week that starts on `weekStart`. */
export function isDateInWeek(
	date: Temporal.PlainDate,
	weekStart: Temporal.PlainDate | null,
): boolean {
	if (!weekStart) return false;
	return getWeekStart(date).equals(weekStart);
}

/** For TV episodes, show "SxE Title" format. */
export function getDisplayTitle(item: ReleaseCalendarItemDto): string {
	if (
		item.mediaType === "show" &&
		item.releaseKind === "episode" &&
		item.seasonNumber !== undefined
	) {
		if (item.episodeNumber !== undefined) {
			return `${item.seasonNumber}x${item.episodeNumber} ${item.title}`;
		}
		return `S${item.seasonNumber} ${item.title}`;
	}
	return item.title;
}

export function getReleaseUrl(item: ReleaseCalendarItemDto): string {
	if (item.mediaType === "movie" && item.movieId) {
		return buildMovieUrl(item.movieId, item.title);
	}
	if (
		item.mediaType === "show" &&
		item.releaseKind === "episode" &&
		item.showId &&
		item.seasonNumber !== undefined &&
		item.episodeNumber !== undefined
	) {
		return buildEpisodeUrl(
			item.showId,
			item.title,
			item.seasonNumber,
			item.episodeNumber,
		);
	}
	if (item.mediaType === "show" && item.showId) {
		return buildShowUrl(item.showId, item.title);
	}
	return "#";
}

function eachDayOfWeek(weekStart: Temporal.PlainDate): Temporal.PlainDate[] {
	return Array.from({ length: 7 }, (_, days) => weekStart.add({ days }));
}

/** Every release in the selected week, flattened and tagged with its day key. */
export function getWeekReleases(
	weekStart: Temporal.PlainDate | null,
	releases: ReleasesByDate,
): DatedRelease[] {
	if (!weekStart) return [];

	const weekReleases: DatedRelease[] = [];

	for (const date of eachDayOfWeek(weekStart)) {
		const dateKey = date.toString();
		const dayReleases = releases[dateKey] || [];
		for (const release of dayReleases) {
			weekReleases.push({ ...release, date: dateKey });
		}
	}

	// Days are visited chronologically; retain arrival order within each day.
	return weekReleases;
}

/** The seven days of the selected week with their releases (Mobile list view). */
export function getWeekDays(
	weekStart: Temporal.PlainDate | null,
	releases: ReleasesByDate,
	today: Temporal.PlainDate = Temporal.Now.plainDateISO(),
): CalendarWeekDay[] {
	if (!weekStart) return [];

	return eachDayOfWeek(weekStart).map((date) => {
		const dateKey = date.toString();
		return {
			date,
			dateKey,
			releases: releases[dateKey] || [],
			isToday: date.equals(today),
		};
	});
}

/** e.g. "Mar 23 - Mar 29" */
export function formatWeekRange(weekStart: Temporal.PlainDate | null): string {
	if (!weekStart) return "";
	const weekEnd = weekStart.add({ days: 6 });
	const options: Intl.DateTimeFormatOptions = {
		month: "short",
		day: "numeric",
	};
	return `${weekStart.toLocaleString("en-US", options)} - ${weekEnd.toLocaleString("en-US", options)}`;
}

/** "Today", or e.g. "Mon, Jan 15". */
export function formatWeekDayLabel(
	date: Temporal.PlainDate,
	today: Temporal.PlainDate = Temporal.Now.plainDateISO(),
): string {
	if (date.equals(today)) return "Today";

	return date.toLocaleString("en-US", {
		weekday: "short",
		month: "short",
		day: "numeric",
	});
}

/**
 * Episode scope for a release row: "S1E5", "Season 2" or "Season Premiere".
 * Same labels as the Mobile App's calendar rows and the Home Upcoming rows.
 */
export function getReleaseEpisodeInfo(
	item: ReleaseCalendarItemDto,
): string | undefined {
	if (item.releaseKind === "episode" && item.seasonNumber !== undefined) {
		if (item.episodeNumber !== undefined) {
			return `S${item.seasonNumber}E${item.episodeNumber}`;
		}
		return `Season ${item.seasonNumber}`;
	}
	if (item.releaseKind === "show") return "Season Premiere";
	return undefined;
}
