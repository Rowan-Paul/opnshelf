import {
	ownCheckInPollMs,
	visibleCheckInsPollMs,
	type WatchingCheckInDto,
} from "@opnshelf/api";
import { isoFromMs } from "@opnshelf/api/time";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const now = 1_800_000_000_000;

beforeEach(() => {
	vi.useFakeTimers({ now });
});
afterEach(() => {
	vi.useRealTimers();
});

/** Check-ins that end this many seconds from now, or null without a runtime. */
const ending = (...seconds: (number | null)[]) => ({
	items: seconds.map(
		(end) =>
			({
				endsAt: end === null ? null : isoFromMs(now + end * 1_000),
			}) as WatchingCheckInDto,
	),
});

it("follows the User's own check-in closely only while there is one", () => {
	expect(ownCheckInPollMs(undefined)).toBe(60_000);
	expect(ownCheckInPollMs(ending())).toBe(60_000);
	expect(ownCheckInPollMs(ending(7_200))).toBe(10_000);
	expect(ownCheckInPollMs(ending(null))).toBe(10_000);
});

it.each([
	["nobody is watching", ending(), 60_000],
	["there is no end time", ending(null), 60_000],
	["the end is far away", ending(7_200), 60_000],
	["the end is before the next poll", ending(7_200, 30, null), 31_000],
	["the end is seconds away", ending(2), 10_000],
	["the device clock runs ahead", ending(-300), 10_000],
])("polls other people's check-ins in time when %s", (_, checkIns, expected) => {
	expect(visibleCheckInsPollMs(checkIns)).toBe(expected);
});
