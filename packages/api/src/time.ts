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

let deviceDateFormatThisTask: string | undefined;

export function deviceDateFormat(): string {
	if (deviceDateFormatThisTask === undefined) {
		const { locale, timeZone, hourCycle } = new Intl.DateTimeFormat(undefined, {
			hour: "numeric",
		}).resolvedOptions();
		deviceDateFormatThisTask = JSON.stringify([locale, timeZone, hourCycle]);
		void Promise.resolve().then(() => {
			deviceDateFormatThisTask = undefined;
		});
	}
	return deviceDateFormatThisTask;
}

const MAX_CACHED_FORMATTERS = 50;
const cachedFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(
	locale: Intl.LocalesArgument,
	options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
	const key = JSON.stringify([
		deviceDateFormat(),
		String(locale ?? ""),
		options,
	]);
	let formatter = cachedFormatters.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options);
		const oldest = cachedFormatters.keys().next().value;
		if (cachedFormatters.size >= MAX_CACHED_FORMATTERS && oldest !== undefined)
			cachedFormatters.delete(oldest);
		cachedFormatters.set(key, formatter);
	}
	return formatter;
}

export function formatInstant(
	value: string | number,
	locale: Intl.LocalesArgument,
	options: Intl.DateTimeFormatOptions,
): string {
	const milliseconds = typeof value === "number" ? value : epochMs(value);
	return Number.isFinite(milliseconds)
		? cachedFormatter(locale, options).format(milliseconds)
		: "";
}

export const NUMERIC_DATE: Intl.DateTimeFormatOptions = {
	year: "numeric",
	month: "numeric",
	day: "numeric",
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
