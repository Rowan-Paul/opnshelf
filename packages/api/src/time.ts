import { Temporal } from "temporal-polyfill";

export const nowMs = (): number => Temporal.Now.instant().epochMilliseconds;

export const nowIso = (): string =>
	Temporal.Now.instant().toString({ fractionalSecondDigits: 3 });

export function parseInstant(value: string): Temporal.Instant | undefined {
	const text = value.replace(/(\.\d{9})\d+/, "$1");
	try {
		return Temporal.Instant.from(text);
	} catch {
		try {
			return Temporal.PlainDateTime.from(text).toZonedDateTime("UTC").toInstant();
		} catch {
			return undefined;
		}
	}
}

export const epochMs = (value: string): number =>
	parseInstant(value)?.epochMilliseconds ?? Number.NaN;

export const isoFromMs = (milliseconds: number): string =>
	Temporal.Instant.fromEpochMilliseconds(milliseconds).toString({
		fractionalSecondDigits: 3,
	});

export function formatInstant(
	value: string | number,
	locale: Intl.LocalesArgument,
	options: Intl.DateTimeFormatOptions,
): string {
	const milliseconds = typeof value === "number" ? value : epochMs(value);
	return Number.isFinite(milliseconds)
		? new Intl.DateTimeFormat(locale, options).format(milliseconds)
		: "";
}

export const NUMERIC_DATE: Intl.DateTimeFormatOptions = {
	year: "numeric",
	month: "numeric",
	day: "numeric",
};

export const NUMERIC_DATE_TIME: Intl.DateTimeFormatOptions = {
	...NUMERIC_DATE,
	hour: "numeric",
	minute: "numeric",
	second: "numeric",
};

export function plainDate(value: string): Temporal.PlainDate | undefined {
	try {
		return Temporal.PlainDate.from(value.slice(0, 10));
	} catch {
		return undefined;
	}
}

export const yearOf = (value: string | null | undefined): number | undefined =>
	value ? plainDate(value)?.year : undefined;
