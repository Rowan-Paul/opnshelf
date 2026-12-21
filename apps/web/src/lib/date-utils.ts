import { formatInstant, isoFromMs, nowIso } from "@opnshelf/api/time";
import { Temporal } from "temporal-polyfill";

export { formatRelativeTime } from "@opnshelf/api";

/**
 * Merge user timezone / time-format preferences into Intl.DateTimeFormat options.
 * Keeps the existing locale and formatting options; only injects the
 * user's timezone and (optionally) forces 24-hour clock.
 */
export function withUserLocale(
	options: Intl.DateTimeFormatOptions,
	timezone?: string,
	timeFormat?: "12h" | "24h",
): Intl.DateTimeFormatOptions {
	const merged: Intl.DateTimeFormatOptions = { ...options };

	if (timezone) {
		merged.timeZone = timezone;
	}

	if (timeFormat === "24h") {
		merged.hour12 = false;
	}

	return merged;
}

/**
 * Format a date-time string into a human-readable date and time.
 * Respects user timezone and 12/24-hour format preferences.
 * Falls back to the raw string if parsing fails.
 */
export function formatDateTime(
	dateString: string,
	timezone?: string,
	timeFormat?: "12h" | "24h",
): string {
	if (!dateString) return "Unknown";
	try {
		return (
			formatInstant(
				dateString,
				"en-US",
				withUserLocale(
					{
						month: "short",
						day: "numeric",
						year: "numeric",
						hour: "numeric",
						minute: "2-digit",
					},
					timezone,
					timeFormat,
				),
			) || dateString
		);
	} catch {
		return dateString;
	}
}

/**
 * Format a date string into a human-readable date.
 * Falls back to the raw string if parsing fails.
 */
export function formatDate(dateString: string, timezone?: string): string {
	if (!dateString) return "Unknown";
	try {
		return (
			formatInstant(
				dateString,
				"en-US",
				withUserLocale(
					{ month: "long", day: "numeric", year: "numeric" },
					timezone,
				),
			) || dateString
		);
	} catch {
		return dateString;
	}
}

/** Thrown when a datetime-local value is empty or cannot be parsed. */
export class InvalidDatetimeLocalError extends Error {
	constructor(readonly value: string) {
		super(`Not a valid datetime-local value: ${JSON.stringify(value)}`);
		this.name = "InvalidDatetimeLocalError";
	}
}

/**
 * The current wall-clock time in `timezone` (browser timezone if omitted),
 * formatted for a `datetime-local` input.
 */
export function nowAsDatetimeLocal(timezone?: string): string {
	return isoAsDatetimeLocal(nowIso(), timezone);
}

/** Format an existing instant in the same timezone as the Watch editor. */
export function isoAsDatetimeLocal(
	iso: string,
	timezone: string = Temporal.Now.timeZoneId(),
): string {
	return Temporal.Instant.from(iso)
		.toZonedDateTimeISO(timezone)
		.toPlainDateTime()
		.toString({ smallestUnit: "minute" });
}

/**
 * Convert a datetime-local input value ("2026-07-04T20:15"), interpreted as
 * wall-clock time in the given IANA timezone (browser timezone if omitted),
 * to a UTC ISO string. Sending the bare string to the backend makes the
 * server parse it as UTC, shifting the stored time by the zone offset.
 *
 * A wall clock that DST skips moves forward by the gap; one that occurs twice
 * means the first occurrence. Both match how `Date` reads a local time.
 */
export function datetimeLocalToISO(
	value: string,
	timezone: string = Temporal.Now.timeZoneId(),
): string {
	// An empty or unparseable field is a caller bug, not a way to express an
	// undated Watch — that is `watchedAt: null`, chosen via "No date". Throwing
	// a typed error keeps a cleared input from taking down a click handler with
	// a bare RangeError from deep inside the conversion.
	let wallClock: Temporal.PlainDateTime;
	try {
		wallClock = Temporal.PlainDateTime.from(value);
	} catch {
		throw new InvalidDatetimeLocalError(value);
	}
	return isoFromMs(wallClock.toZonedDateTime(timezone).epochMilliseconds);
}
