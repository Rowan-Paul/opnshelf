import { describe, expect, it } from "vitest";
import {
	calendarDateFormatter,
	type Existing,
	matchTitle,
	type PlanItem,
	planTransfer,
	type TransferOptions,
	transferRkey,
} from "./transfer-plan";

const options: TransferOptions = {
	watches: true,
	ratings: true,
	reviews: true,
	watchlist: true,
	lists: true,
	includeDeleted: false,
	reviewSpoilers: false,
};
const nothing = (): Existing => ({
	watches: [],
	ratings: new Map(),
	reviews: [],
	watchlist: new Set(),
	lists: new Map(),
});
let next = 0;
const item = (partial: Partial<PlanItem>): PlanItem => ({
	id: `item-${next++}`,
	kind: "watch",
	rkey: `rkey-${next}`,
	deleted: false,
	titleId: "knives-out",
	movieId: "546554",
	data: {},
	choice: null,
	...partial,
});
const outcomes = (
	items: PlanItem[],
	existing = nothing(),
	chosen = options,
) => {
	const plan = planTransfer(items, existing, chosen);
	return items.map((i) => plan.get(i.id)?.outcome);
};

describe("planTransfer", () => {
	it("keeps rewatches distinct and gives a diary film no undated Watch", () => {
		expect(
			outcomes([
				item({ data: { watchedDate: "2026-11-27" } }),
				item({ data: { watchedDate: "2026-11-29" } }),
				item({}),
			]),
		).toEqual(["pending", "pending", "excluded"]);
	});

	it("gives one film under two spellings no undated Watch beside its diary entry", () => {
		expect(
			outcomes([
				item({ titleId: "translated", data: { watchedDate: "2026-11-27" } }),
				item({ titleId: "original" }),
			]),
		).toEqual(["pending", "excluded"]);
	});

	it("does not let a corrected Watch absorb a rewatch on its new date", () => {
		const first = item({ rkey: "first", data: { watchedDate: "2026-05-01" } });
		const rewatch = item({ data: { watchedDate: "2026-05-02" } });
		// The Watch transferred from the 1 May entry was later moved to 2 May.
		const existing = {
			...nothing(),
			watches: [{ rkey: "first", movieId: "546554", date: "2026-05-02" }],
		};
		expect(outcomes([first, rewatch], existing)).toEqual([
			"existing",
			"pending",
		]);
	});

	it("gives a film that was only marked watched one No date Watch", () => {
		expect(outcomes([item({ titleId: "heat", movieId: "949" })])).toEqual([
			"pending",
		]);
		expect(
			outcomes([item({ titleId: "heat", movieId: "949" })], {
				...nothing(),
				watches: [{ rkey: "mine", movieId: "949", date: "2020-01-01" }],
			}),
		).toEqual(["existing"]);
	});

	it("skips a Watch the Shelf already has on that date, once per Watch", () => {
		const existing = {
			...nothing(),
			watches: [{ rkey: "mine", movieId: "546554", date: "2026-11-27" }],
		};
		expect(
			outcomes(
				[
					item({ data: { watchedDate: "2026-11-27" } }),
					item({ data: { watchedDate: "2026-11-27" } }),
				],
				existing,
			),
		).toEqual(["existing", "pending"]);
	});

	it("recognises its own earlier writes on a repeated upload", () => {
		const first = item({ data: { watchedDate: "2026-11-27" } });
		const second = item({ data: { watchedDate: "2026-11-27" } });
		expect(
			outcomes([first, second], {
				...nothing(),
				watches: [
					{ rkey: first.rkey, movieId: "546554", date: "2026-11-27" },
					// The User corrected this Watch's date after the first transfer.
					{ rkey: second.rkey, movieId: "546554", date: "2026-11-30" },
				],
			}),
		).toEqual(["existing", "existing"]);
	});

	it("falls back to a No date Watch when the only diary entry is deleted", () => {
		const rows = [
			item({ deleted: true, data: { watchedDate: "2026-11-19" } }),
			item({}),
		];
		expect(outcomes(rows)).toEqual(["excluded", "pending"]);
		expect(
			outcomes(rows, nothing(), { ...options, includeDeleted: true }),
		).toEqual(["pending", "excluded"]);
	});

	it("keeps a different Opnshelf Rating until Letterboxd is chosen", () => {
		const existing = { ...nothing(), ratings: new Map([["546554", 8]]) };
		const rating = (choice: string | null, value = 10) =>
			item({ kind: "rating", data: { rating: value }, choice });
		expect(outcomes([rating(null)], existing)).toEqual(["conflict"]);
		expect(outcomes([rating("letterboxd")], existing)).toEqual(["pending"]);
		expect(outcomes([rating(null, 8)], existing)).toEqual(["existing"]);
	});

	it("skips a Review with the same text and rejects one that is too long", () => {
		const review = (text: string) =>
			item({ kind: "review", data: { review: text } });
		expect(
			outcomes([review("Loved it"), review("x".repeat(20001))], {
				...nothing(),
				reviews: [{ rkey: "mine", movieId: "546554", markdown: "Loved it" }],
			}),
		).toEqual(["existing", "failed"]);
	});

	it("adds only missing titles to the watchlist and to a same-named List", () => {
		expect(
			outcomes(
				[
					item({ kind: "watchlist" }),
					item({ kind: "watchlist", movieId: "949" }),
					item({ kind: "listItem", data: { listName: "Favourites" } }),
					item({
						kind: "listItem",
						movieId: "949",
						data: { listName: "Favourites" },
					}),
				],
				{
					...nothing(),
					watchlist: new Set(["546554"]),
					lists: new Map([["favourites", new Set(["949"])]]),
				},
			),
		).toEqual(["existing", "pending", "pending", "existing"]);
	});

	it("leaves unmatched films unresolved and unselected types out", () => {
		expect(
			outcomes(
				[item({ movieId: null }), item({ kind: "rating", movieId: null })],
				nothing(),
				{ ...options, ratings: false },
			),
		).toEqual(["unresolved", "excluded"]);
	});
});

describe("matchTitle", () => {
	const results = [
		{ id: 1, title: "Hamlet", release_date: "1996-12-25" },
		{ id: 2, title: "Hamlet", release_date: "1990-12-19" },
		{ id: 3, title: "Amélie", original_title: "Le Fabuleux Destin" },
	];
	it("accepts the one movie with that title in that year", () => {
		expect(matchTitle(results, "Hamlet", 1996)).toBe("1");
		expect(matchTitle(results, "hamlet!", 1991)).toBe("2");
	});
	it("takes only the exact year when asked to", () => {
		expect(matchTitle(results, "Hamlet", 1991, 0)).toBeNull();
		expect(matchTitle(results, "Hamlet", 1990, 0)).toBe("2");
	});
	it("leaves an ambiguous or missing title for the User", () => {
		expect(matchTitle(results, "Hamlet", 0)).toBeNull();
		expect(matchTitle(results, "Hamlet", 2009)).toBeNull();
		expect(matchTitle(results, "Macbeth", 1996)).toBeNull();
	});
	it("ignores accents and matches the original title", () => {
		expect(matchTitle(results, "Amelie", 0)).toBe("3");
		expect(matchTitle(results, "Le fabuleux destin", 0)).toBe("3");
	});
});

describe("identity helpers", () => {
	it("derives one stable record key per Letterboxd row", () => {
		const key = transferRkey("did:plc:a", "watch", "https://boxd.it/hw77Kj");
		expect(key).toMatch(/^[0-9a-f]{32}$/);
		expect(transferRkey("did:plc:a", "watch", "https://boxd.it/hw77Kj")).toBe(
			key,
		);
		expect(
			transferRkey("did:plc:a", "review", "https://boxd.it/hw77Kj"),
		).not.toBe(key);
	});
	it("does not resolve the timezone until a dated Watch needs it", () => {
		const format = calendarDateFormatter("Invalid/Zone");
		expect(() => format(new Date(0))).toThrow(RangeError);
	});
	it("reads a Watch's calendar date where its owner lives", () => {
		const format = calendarDateFormatter("Europe/Amsterdam");
		expect(format(new Date("2026-11-27T23:30:00Z"))).toBe("2026-11-28");
		expect(format(new Date("2026-07-27T22:30:00Z"))).toBe("2026-07-28");
	});
});
