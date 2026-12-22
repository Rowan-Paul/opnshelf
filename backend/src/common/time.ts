/**
 * Backend's clock, and the only module that creates a `Date` (ADR 0058).
 * Prisma reads and writes `Date`, so the `db*` helpers convert on the way in.
 */

export const nowMs = (): number => Temporal.Now.instant().epochMilliseconds;

/** The shape AT Protocol's generated record types ask for. */
type IsoInstant =
	`${string}-${string}-${string}T${string}:${string}:${string}Z`;

/** `Instant.toString()` drops zero milliseconds; records and DTOs keep them. */
export const toIso = (instant: Temporal.Instant): IsoInstant =>
	instant.toString({ fractionalSecondDigits: 3 }) as IsoInstant;

export const nowIso = (): IsoInstant => toIso(Temporal.Now.instant());

/** Today's UTC date, as `YYYY-MM-DD`. */
export const utcToday = (): string =>
	Temporal.Now.plainDateISO("UTC").toString();

/**
 * Read an ISO timestamp. A missing offset or time means UTC, as `Date` does on
 * our servers. Cut to milliseconds, which is all that Postgres stores: external
 * records carry microseconds and would otherwise never equal their saved copy.
 * AT Protocol allows more fractional digits than the nine Temporal reads.
 */
export function parseInstant(value: string): Temporal.Instant | undefined {
	const text = value.replace(/(\.\d{9})\d+/, "$1");
	let instant: Temporal.Instant;
	try {
		instant = Temporal.Instant.from(text);
	} catch {
		try {
			instant = Temporal.PlainDateTime.from(text)
				.toZonedDateTime("UTC")
				.toInstant();
		} catch {
			return undefined;
		}
	}
	return Temporal.Instant.fromEpochMilliseconds(instant.epochMilliseconds);
}

function requireInstant(value: string): Temporal.Instant {
	const instant = parseInstant(value);
	if (!instant) throw new RangeError("Invalid time value");
	return instant;
}

/** Epoch milliseconds of an ISO timestamp, or `NaN` when it is not one. */
export const epochMs = (value: string): number =>
	parseInstant(value)?.epochMilliseconds ?? Number.NaN;

/** Normalize an ISO timestamp to UTC with milliseconds; throws when invalid. */
export const isoOf = (value: string): IsoInstant =>
	toIso(requireInstant(value));

/** The year of a `YYYY-MM-DD` date; throws when invalid. */
export const yearOf = (date: string): number =>
	Temporal.PlainDate.from(date).year;

export const instantOf = (date: Date): Temporal.Instant =>
	Temporal.Instant.fromEpochMilliseconds(date.getTime());

export const dbDate = (
	value: Pick<Temporal.Instant, "epochMilliseconds">,
): Date => new Date(value.epochMilliseconds);

export const dbNow = (): Date => dbDate(Temporal.Now.instant());

/** A timestamp for Prisma from an ISO string; throws when invalid. */
export const dbDateOf = (value: string): Date => dbDate(requireInstant(value));

export const dbDateFromMs = (milliseconds: number): Date =>
	dbDate(Temporal.Instant.fromEpochMilliseconds(Math.trunc(milliseconds)));

/** Now plus `milliseconds`, which may be negative. */
export const dbDateFromNow = (milliseconds: number): Date =>
	dbDate(
		Temporal.Now.instant().add({ milliseconds: Math.trunc(milliseconds) }),
	);

/** The last instant a `Date` can hold. */
export const MAX_EPOCH_MS = 8.64e15;

/** HTTP dates ("Wed, 21 Oct 2026 07:28:00 GMT") are a format Temporal rejects. */
export const httpDateMs = (value: string): number => Date.parse(value);

export function isTimeZone(value: string): boolean {
	try {
		Temporal.Now.zonedDateTimeISO(value);
		return true;
	} catch {
		return false;
	}
}
