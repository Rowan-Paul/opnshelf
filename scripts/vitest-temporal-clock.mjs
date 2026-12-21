// Vitest's fake timers replace `Date` but not Node's native Temporal, so a
// frozen or advanced clock would not reach application code. Read it from
// `Date` instead. Loaded through `setupFiles` in every workspace.
const instant = () => Temporal.Instant.fromEpochMilliseconds(Date.now());
const zoned = (timeZone = Temporal.Now.timeZoneId()) => instant().toZonedDateTimeISO(timeZone);

Object.assign(Temporal.Now, {
	instant,
	zonedDateTimeISO: zoned,
	plainDateTimeISO: (timeZone) => zoned(timeZone).toPlainDateTime(),
	plainDateISO: (timeZone) => zoned(timeZone).toPlainDate(),
	plainTimeISO: (timeZone) => zoned(timeZone).toPlainTime(),
});
