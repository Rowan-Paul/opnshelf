import {
	BINGERS_INTEGRATION,
	type IntegrationIssueDto,
	integrationBulkReview,
	integrationItemTitle,
	integrationReviewCard,
	integrationReviewFilters,
	integrationReviewNotice,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { describe, expect, it } from "vitest";

const record = (displayValue: string, extra = {}) => ({
	key: "key",
	kind: "watch",
	mediaType: "movie",
	mediaId: "1",
	title: "Heat",
	season: 0,
	episode: 0,
	displayValue,
	...extra,
});
const item = (overrides: Record<string, unknown>) =>
	({
		id: "one",
		kind: "watch",
		ignored: false,
		recovery: "choose",
		issue: "Choose which watch date to keep.",
		opnshelf: record("2024-03-03T20:15:00.000Z"),
		remote: record("2024-03-05T20:15:00.000Z"),
		opnshelfVersion: "local-1",
		remoteVersion: "remote-1",
		candidates: [],
		...overrides,
	}) as unknown as IntegrationIssueDto;
const cardOf = (overrides: Record<string, unknown> = {}) =>
	integrationReviewCard(item(overrides), TRAKT_INTEGRATION);
const comparison = {
	opnshelf: { notes: [], order: [] },
	remote: { notes: [], order: [] },
	onlyOpnshelf: ["Aftersun", "Paterson"],
	onlyRemote: ["Arrival"],
	inBoth: ["Columbus"],
	changes: [],
	removedFromOpnshelf: ["Aftersun", "Paterson"],
	removedFromRemote: ["Arrival"],
};

describe("the question an item asks", () => {
	it("marks only the part of a watch date that differs", () => {
		const card = cardOf();
		expect(card.question).toBe("Which watch date is right?");
		expect(card.sides[0].value).toMatchObject({
			type: "date",
			dateDiffers: true,
			timeDiffers: false,
		});
		expect(card.sides[1].choice).toMatchObject({
			label: "Keep this date",
			body: {
				action: "remote",
				opnshelfVersion: "local-1",
				remoteVersion: "remote-1",
			},
			confirm: { title: "Replace the watch date in Opnshelf?" },
		});
	});

	it("shows a Rating in stars and what the choice replaces", () => {
		const card = cardOf({
			kind: "rating",
			issue: "Both services have different Ratings. Choose which to use.",
			opnshelf: record("7"),
			remote: record("2"),
		});
		expect(card.sides.map((side) => side.choice?.label)).toEqual([
			"Keep 3.5 stars",
			"Keep 1 star",
		]);
		expect(card.sides[0].choice?.confirm?.change).toEqual({
			label: "Heat on Trakt",
			from: "1 star",
			to: "3.5 stars",
		});
	});

	it("names what a List choice removes and adds", () => {
		const card = cardOf({ kind: "list", listComparison: comparison });
		const [local, remote] = card.sides;
		expect(local.value).toMatchObject({
			sections: [
				{ heading: "Only in Opnshelf (2)", titles: ["Aftersun", "Paterson"] },
			],
		});
		expect(local.choice?.confirm).toMatchObject({
			title: "Change this List on Trakt?",
			label: "Remove 1 and add 2",
			destructive: true,
		});
		expect(remote.choice?.confirm?.lists).toEqual([
			{ heading: "Removed in Opnshelf", titles: ["Aftersun", "Paterson"] },
			{ heading: "Added in Opnshelf", titles: ["Arrival"] },
		]);
	});

	it("shows the text and order that differ when the titles are the same", () => {
		const [local, remote] = cardOf({
			kind: "list",
			listComparison: {
				...comparison,
				onlyOpnshelf: [],
				onlyRemote: [],
				changes: ["description", "notes", "order"],
				opnshelf: {
					description: "For rainy days",
					notes: [{ title: "Her", note: "With headphones" }],
					order: ["Her", "Heat"],
				},
				remote: {
					description: "",
					notes: [{ title: "Her", note: "" }],
					order: ["Heat", "Her"],
				},
			},
		}).sides.map((side) => side.value);
		expect(local).toMatchObject({
			sections: [
				{ heading: "No extra titles", titles: [] },
				{ heading: "Description", titles: ["For rainy days"] },
				{ heading: "Notes that differ", titles: ["Her: With headphones"] },
				{
					heading: "Order of the titles in both",
					titles: ["1. Her", "2. Heat"],
				},
			],
		});
		expect(remote).toMatchObject({
			sections: [
				{},
				{ titles: ["No description"] },
				{ titles: ["Her: no note"] },
				{ titles: ["1. Heat", "2. Her"] },
			],
		});
	});

	it("says which titles stay when a List syncs one way", () => {
		const card = cardOf({
			kind: "list",
			listComparison: {
				...comparison,
				changes: ["name", "order"],
				removedFromRemote: [],
			},
		});
		const confirm = card.sides[0].choice?.confirm;
		expect(confirm).toMatchObject({
			label: "Add 2 titles",
			destructive: false,
		});
		expect(confirm?.body).toBe(
			"This also replaces the name and the order on Trakt. 1 title only on Trakt stays there, because you sync one way.",
		);
	});

	it("asks to keep or delete a Watch that is only on one side", () => {
		const card = cardOf({
			remote: undefined,
			issue:
				"Both services changed this Watch. Choose which version to keep; choosing a missing version deletes the other.",
		});
		expect(card.question).toBe(
			"This Watch isn’t on Trakt. Do you still want it?",
		);
		expect(card.detail).toMatch(/^You also changed it in Opnshelf/);
		expect(
			card.choices.map(({ label, tone, body }) => [label, tone, body.action]),
		).toEqual([
			["Keep it and send to Trakt", "primary", "opnshelf"],
			["Delete from Opnshelf", "destructive", "remote"],
		]);
		expect(card.choices[1].confirm?.destructive).toBe(true);
	});

	it("never offers to change a service that only sends", () => {
		const both = integrationReviewCard(item({}), BINGERS_INTEGRATION);
		expect(both.sides.map((side) => Boolean(side.choice))).toEqual([
			false,
			true,
		]);
		const gone = integrationReviewCard(
			item({ remote: undefined }),
			BINGERS_INTEGRATION,
		);
		expect(gone.choices.map((choice) => choice.body.action)).toEqual([
			"remote",
		]);
	});

	it("offers one clear link, or one per possible duplicate", () => {
		const duplicate = (count: number) =>
			cardOf({
				recovery: "retry",
				remote: undefined,
				issue: "Confirm whether these Watches are the same viewing.",
				candidates: Array.from({ length: count }, (_, index) =>
					record(`2024-03-0${index + 3}T20:19:00.000Z`, { key: `k${index}` }),
				),
			}).choices.map((choice) => choice.body);
		expect(duplicate(1)).toEqual([
			{ action: "link", candidateKey: "k0", opnshelfVersion: "local-1" },
			{ action: "separate" },
		]);
		expect(duplicate(2).map((body) => body.candidateKey)).toEqual([
			"k0",
			"k1",
			undefined,
		]);
	});

	it("asks which title it is only when that is the problem", () => {
		const remote = record("2024-03-03T20:15:00.000Z", { mediaId: null });
		const unmatched = { recovery: "retry", opnshelf: undefined, remote };
		expect(
			cardOf({ ...unmatched, issue: "Choose a TMDB match for this title." }),
		).toMatchObject({
			question: "Which title is this?",
			match: { search: "Heat", prominent: true },
		});
		expect(
			cardOf({ ...unmatched, issue: "Bingers sent an unknown episode." }),
		).toMatchObject({
			detail: "Bingers sent an unknown episode.",
			match: { prominent: false },
		});
	});

	it("requires a look on the provider before an unconfirmed transfer is decided", () => {
		const card = cardOf({
			kind: "review",
			recovery: "verify",
			remote: undefined,
		});
		expect(card.question).toBe("Did Trakt receive this Review?");
		expect(card.choices[0].confirm).toBeUndefined();
		for (const choice of card.choices.slice(1)) {
			expect(choice.body.confirmedRemoteMissing).toBe(true);
			expect(choice.confirm?.check).toBe(
				"I looked on Trakt and this Review isn’t there.",
			);
		}
	});

	it("explains an unknown problem in the server’s words, with a retry", () => {
		const card = cardOf({ recovery: "retry", issue: "Trakt said no." });
		expect(card.detail).toBe("Trakt said no.");
		expect(card.choices.map((choice) => choice.label)).toEqual(["Try again"]);
	});

	it("clears an item that is gone from both services", () => {
		const card = cardOf({ opnshelf: undefined, remote: undefined });
		expect(card.title).toBe("Removed item");
		expect(card.choices.map((choice) => choice.label)).toEqual([
			"Clear this item",
		]);
	});
});

it("adds the year to movies and shows, not to an episode", () => {
	expect(integrationItemTitle(item({ year: 1995 }))).toBe("Heat (1995)");
	const episode = { mediaType: "episode", season: 1, episode: 2 };
	expect(
		integrationItemTitle(item({ year: 1995, opnshelf: record("", episode) })),
	).toBe("Heat · S1E2");
});

it("offers one choice for all dates and Ratings, never for Lists", () => {
	const bulk = (group: "watchDates" | "ratings" | "lists", count = 3) =>
		integrationBulkReview(group, count, TRAKT_INTEGRATION);
	expect(bulk("lists")).toBeNull();
	expect(bulk("ratings", 1)).toBeNull();
	expect(bulk("ratings")?.choices.map((choice) => choice.body)).toEqual([
		{ action: "opnshelf", allRatings: true, expectedCount: 3 },
		{ action: "remote", allRatings: true, expectedCount: 3 },
	]);
	expect(bulk("watchDates")?.choices[0].body).toEqual({
		action: "opnshelf",
		applyToAll: true,
		expectedCount: 3,
	});
});

it("shows filters only when there is something to filter", () => {
	const groups = { watchDates: 2, ratings: 0, lists: 0, other: 0 };
	expect(integrationReviewFilters(undefined, undefined)).toEqual([]);
	expect(integrationReviewFilters(groups, undefined)).toEqual([]);
	expect(
		integrationReviewFilters({ ...groups, lists: 1 }, undefined).map(
			({ label, count }) => [label, count],
		),
	).toEqual([
		["All", 3],
		["Watch dates", 2],
		["Lists", 1],
	]);
});

it("explains why choices wait", () => {
	expect(integrationReviewNotice({ status: "active" }, "Trakt")).toBeNull();
	expect(integrationReviewNotice({ status: "paused" }, "Trakt")).toMatchObject({
		reconnect: false,
	});
	expect(
		integrationReviewNotice({ status: "reconnect" }, "Trakt"),
	).toMatchObject({ reconnect: true });
});
