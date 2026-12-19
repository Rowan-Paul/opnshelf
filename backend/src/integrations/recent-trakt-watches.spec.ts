import { prioritizeRecentTraktWatches } from "./recent-trakt-watches";
import type { SyncRecord } from "./reconcile";

function entry(key: string) {
	return {
		kind: "watch",
		eligible: true,
		linked: false,
		pending: null as unknown,
		resolution: null as string | null,
		issue: null as string | null,
		localKey: null as string | null,
		remoteKey: key,
	};
}

function watch(key: string, value: string | null): SyncRecord {
	return {
		key,
		kind: "watch",
		mediaType: "movie",
		mediaId: "456",
		season: 0,
		episode: 0,
		title: "Film",
		value,
	};
}

it("puts recent Watches first without moving pending, linked, ineligible or non-Watch work", () => {
	const entries = [
		entry("undated"),
		{ ...entry("pending"), pending: {} },
		{ ...entry("linked"), linked: true },
		entry("older"),
		{ ...entry("matched"), localKey: "existing" },
		{ ...entry("rating"), kind: "rating" },
		{ ...entry("out-of-scope"), eligible: false },
		{ ...entry("conflict"), issue: "needs attention" },
		entry("recent"),
		entry("same-time"),
	];
	const remote = new Map(
		entries.map(({ remoteKey }) => [remoteKey, watch(remoteKey, "2026-03-05")]),
	);
	remote.set("undated", watch("undated", null));
	remote.set("older", watch("older", "2015-03-05"));
	prioritizeRecentTraktWatches(entries, remote);
	expect(entries.map((e) => e.remoteKey)).toEqual([
		"recent",
		"pending",
		"linked",
		"same-time",
		"matched",
		"rating",
		"out-of-scope",
		"conflict",
		"older",
		"undated",
	]);
});

it("orders a 30,000-Watch backlog without dropping or duplicating entries", () => {
	const entries = Array.from({ length: 30_000 }, (_, i) => entry(String(i)));
	const remote = new Map(
		entries.map(({ remoteKey }, index) => [
			remoteKey,
			watch(remoteKey, new Date(Date.UTC(2020, 0, 1, index)).toISOString()),
		]),
	);
	prioritizeRecentTraktWatches(entries, remote);
	expect(entries.map((e) => Number(e.remoteKey))).toEqual(
		Array.from({ length: 30_000 }, (_, index) => 29_999 - index),
	);
});
