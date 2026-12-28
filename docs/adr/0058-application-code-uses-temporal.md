# ADR 0058: Application code uses Temporal

Status: Accepted; implemented. Refs #921.

## Context

`Date` is an instant that is often read as something else. Opnshelf also works
with calendar days (a release date, a Shelf day, a recap period) and wall-clock
times in a User's timezone (a Watch date, the 09:00 notification slot). Doing
that with `Date` took hand-written offset loops, `formatToParts` parsing and
local-midnight tricks, repeated across Web, Mobile and Backend.

It also produced wrong dates. The release calendar API sends `YYYY-MM-DD`, which
`new Date()` reads as midnight UTC, so west of UTC a release showed a day early
on Web Home and in the Mobile App. Mobile also asked for its Upcoming releases
by UTC day.

Using Temporal only for calendar days would leave two APIs side by side, and
every author would have to know which one a value needs.

## Decision

1. **All application code uses Temporal**, plain timestamps included.
   `PlainDate` for a day, `ZonedDateTime` for a time in a User's timezone,
   `Instant` for a timestamp. A release date never passes through an instant.
2. **`Date` exists only where a library or format requires one**, and is created
   in two modules: `backend/src/common/time.ts` (Prisma columns, HTTP dates) and
   `apps/mobile/src/lib/native-date.ts` (the native date picker). Reading a
   `Date` that Prisma or the picker returned is fine.
3. **Everyday conversions go through a time module**: `common/time` in Backend,
   `@opnshelf/api/time` in the clients. Timestamps are written with three
   fractional digits and cut to milliseconds, as `Date` did.
4. **Backend uses Node.js 26's native Temporal; the clients import
   `temporal-polyfill`.** Hermes has no Temporal and Safari only since 27.3. The
   polyfill returns the native implementation where there is one, so Web's
   server rendering is native too. TypeScript 5 has no Temporal types, so Backend
   takes them from `temporal-spec`.
5. **`pnpm check:temporal` enforces this**, locally and in CI. Tests and
   operator scripts are exempt.

## Consequences

- Web downloads about 19 KB of compressed polyfill on every page, including in
  browsers that have Temporal natively.
- Mobile needs no native module, so this can ship as an OTA update.
- Node.js 26 is the minimum for Backend and for running any workspace's tests.
- When every supported client has Temporal, removing the polyfill is an import
  change.
- Vitest's fake timers control the global Temporal, but `temporal-polyfill` keeps
  the native object it found at import. Web and Mobile tests therefore load
  `scripts/vitest-temporal-clock.mjs`, which reads the clock from `Date`.
- Temporal rejects loose input that `Date` guessed at, such as `Dec 1, 2026`.
  ISO strings without an offset mean UTC in the time modules.
- A wall-clock time that DST repeats now means its first occurrence. The old Web
  conversion picked the second.
- Building an `Intl.DateTimeFormat` is far slower than using one, above all in
  Hermes, so `formatInstant` keeps up to 50, keyed by locale and every option.
  The limit is there because Web's server formats for every User's timezone. The
  key also holds the device's own locale, timezone and hour cycle, read once per
  task, because the reader can change them while the app is open. A memoised
  component that prints a device date takes `deviceDateFormat()` as a prop.
