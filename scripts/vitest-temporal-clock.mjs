// Vitest's fake timers swap `globalThis.Temporal`, but temporal-polyfill keeps
// the native object it found at import, so a frozen or advanced clock would not
// reach Web and Mobile code. Make that object read the clock from `Date`, which
// the fake timers do control. Loaded through `setupFiles` in both clients.
const instant = () => Temporal.Instant.fromEpochMilliseconds(Date.now());
const zoned = (timeZone = Temporal.Now.timeZoneId()) => instant().toZonedDateTimeISO(timeZone);

Object.assign(Temporal.Now, {
	instant,
	zonedDateTimeISO: zoned,
	plainDateTimeISO: (timeZone) => zoned(timeZone).toPlainDateTime(),
	plainDateISO: (timeZone) => zoned(timeZone).toPlainDate(),
	plainTimeISO: (timeZone) => zoned(timeZone).toPlainTime(),
});
