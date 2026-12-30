import {
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationIssuesDto,
	type IntegrationResolveDto,
	type SyncStatusDto,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IgnoredSyncItems, IntegrationReview } from "./IntegrationReview";

const capture = vi.hoisted(() => vi.fn());
vi.mock("#/integrations/posthog/provider", () => ({ posthog: { capture } }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<span>{children}</span>
	),
}));

type Query = Parameters<IntegrationDefinition["api"]["issues"]>[0];
const RATING = "Both services have different Ratings. Choose which to use.";
const DATE = "Choose which watch date to keep.";
const record = (title: string, displayValue: string) => ({
	key: title,
	mediaType: "movie",
	mediaId: "1",
	title,
	displayValue,
});
const rating = (id: string, extra = {}) =>
	({
		id,
		kind: "rating",
		recovery: "choose",
		ignored: false,
		issue: RATING,
		opnshelf: record(id, "8"),
		remote: record(id, "6"),
		candidates: [],
		...extra,
	}) as unknown as IntegrationIssueDto;
const date = (id: string, value = "2024-03-03T20:15:00.000Z") =>
	rating(id, {
		kind: "watch",
		issue: DATE,
		opnshelf: record(id, value),
		remote: record(id, "2024-03-04T01:15:00.000Z"),
	});

let queue: IntegrationIssueDto[];
const groupOf = (item: IntegrationIssueDto) =>
	item.issue === RATING
		? "ratings"
		: item.issue === DATE
			? "watchDates"
			: "other";
/** Answers like the server: `itemId` wins over `page` while the item is there. */
const answer = (query: Query): IntegrationIssuesDto => {
	const view = queue.filter(
		(item) => item.ignored === (query.view === "ignored"),
	);
	const matching = view.filter(
		(item) => !query.group || groupOf(item) === query.group,
	);
	const index = matching.findIndex((item) => item.id === query.itemId);
	const totalPages = Math.max(1, Math.ceil(matching.length / query.pageSize));
	const page =
		index >= 0
			? Math.floor(index / query.pageSize) + 1
			: Math.min(query.page, totalPages);
	const count = (group: string) =>
		view.filter((item) => groupOf(item) === group).length;
	return {
		items: matching.slice((page - 1) * query.pageSize, page * query.pageSize),
		groups: {
			watchDates: count("watchDates"),
			ratings: count("ratings"),
			lists: 0,
			other: count("other"),
		},
		...(query.group ? { selection: matching.map((i) => i.id).join() } : {}),
		total: matching.length,
		page,
		pageSize: query.pageSize,
		totalPages,
		hasPreviousPage: page > 1,
		hasNextPage: page < totalPages,
	} as IntegrationIssuesDto;
};
const issues = vi.fn(async (query: Query) => answer(query));
const settle = (id: string, body: IntegrationResolveDto) => {
	const target = queue.find((item) => item.id === id);
	const covered = queue.filter((item) =>
		body.applyToAll || body.allRatings
			? groupOf(item) === (target && groupOf(target)) ||
				body.action === "ignore" ||
				body.action === "undo"
			: item.id === id,
	);
	queue =
		body.action === "ignore" || body.action === "undo"
			? queue.map((item) =>
					covered.includes(item)
						? { ...item, ignored: body.action === "ignore" }
						: item,
				)
			: queue.filter((item) => !covered.includes(item));
};
const resolve = vi.fn(async (id: string, body: IntegrationResolveDto) => {
	settle(id, body);
	return {} as SyncStatusDto;
});
const matches = vi.fn(async () => [
	{ tmdbId: "121", mediaType: "movie" as const, title: "Monster", year: 2023 },
]);
const integration: IntegrationDefinition = {
	...TRAKT_INTEGRATION,
	api: { ...TRAKT_INTEGRATION.api, issues, resolve, matches },
};
let client: QueryClient;
const mount = (overrides: Partial<SyncStatusDto> = {}, ignored = false) =>
	render(
		<QueryClientProvider client={client}>
			{ignored ? (
				<IgnoredSyncItems integration={integration} />
			) : (
				<IntegrationReview
					integration={integration}
					status={
						{ status: "active", ignored: 0, ...overrides } as SyncStatusDto
					}
				/>
			)}
		</QueryClientProvider>,
	);
const title = (name: string) => screen.findByRole("heading", { name });
const click = async (
	name: string | RegExp,
	inside: Pick<typeof screen, "findByRole"> = screen,
) => fireEvent.click(await inside.findByRole("button", { name }));
const dialog = async () => within(await screen.findByRole("dialog"));
/** Reads the shown item again, like the ten-second refresh does. */
const refresh = () =>
	client.invalidateQueries({ queryKey: ["trakt-sync", "issues"] });

beforeEach(() => {
	vi.clearAllMocks();
	queue = [rating("Alien"), rating("Brazil"), date("Contact")];
	client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
});
afterEach(() => {
	cleanup();
	client.clear();
});

it.each([
	"2024-03-03T20:15:00.000Z",
	"No date",
])("names both watch date services when Opnshelf shows %s", async (value) => {
	queue = [date("Contact", value)];
	mount();
	await title("Contact");
	for (const service of ["Opnshelf", "Trakt"]) {
		expect(
			screen.getByRole("button", { name: `Keep this date from ${service}` }),
		).toBeTruthy();
	}
});

it("names the exact change, then shows and focuses the next item", async () => {
	mount();
	await title("Alien");
	expect(screen.getByText(/^3 left\./)).toBeTruthy();
	await click("Keep 4 stars");
	const confirm = await dialog();
	expect(
		confirm.getByText("Replace the Rating on Trakt?").textContent,
	).toBeTruthy();
	expect(confirm.getByText("Alien on Trakt")).toBeTruthy();
	expect(confirm.getByText("3 stars").tagName).toBe("S");
	expect(resolve).not.toHaveBeenCalled();
	await click("Replace Rating", confirm);
	const next = await title("Brazil");
	expect(resolve).toHaveBeenCalledWith("Alien", { action: "opnshelf" });
	expect(screen.getByText("Saved. Trakt gets 4 stars.")).toBeTruthy();
	expect(screen.getByText(/^2 left, 1 done\./)).toBeTruthy();
	await waitFor(() => expect(document.activeElement).toBe(next));
	expect(capture).toHaveBeenCalledWith("integration_issue_action_completed", {
		provider: "trakt",
		platform: "web",
		action: "opnshelf",
		record_type: "rating",
		all_ratings: false,
	});
});

it("stays on the item being read when another returns before it", async () => {
	queue = [rating("Brazil"), rating("Contact")];
	mount();
	await title("Brazil");
	queue = [rating("Alien"), ...queue];
	await refresh();
	await screen.findByText("2 of 3");
	expect(await title("Brazil")).toBeTruthy();
	await click("Skip for now");
	await title("Contact");
	await click("Previous");
	await title("Brazil");
	await click("Previous");
	await title("Alien");
});

it("does not move focus when items refresh by themselves", async () => {
	mount();
	await title("Alien");
	const skip = screen.getByRole("button", { name: "Skip for now" });
	skip.focus();
	await refresh();
	await waitFor(() => expect(issues).toHaveBeenCalledTimes(2));
	expect(document.activeElement).toBe(skip);
});

it("filters by group and settles all of it with the number that was shown", async () => {
	mount();
	await title("Alien");
	expect(screen.queryByRole("button", { name: /^Resolve all/ })).toBeNull();
	await click(/^Ratings/);
	await click("Resolve all 2");
	const bulk = await dialog();
	expect(await bulk.findByText("Brazil")).toBeTruthy();
	expect(bulk.queryByText("Contact")).toBeNull();
	await click("Keep Trakt for all 2", bulk);
	// The filter is empty now, so the rest of the queue shows.
	await title("Contact");
	expect(resolve).toHaveBeenCalledWith("Alien", {
		action: "remote",
		allRatings: true,
		expectedCount: 2,
		selection: "Alien,Brazil",
	});
	expect(screen.getByText(/^1 left, 2 done\./)).toBeTruthy();
	expect(screen.queryByText("All caught up")).toBeNull();
});

it("settles all of the only group without a filter", async () => {
	queue = [rating("Alien"), rating("Brazil")];
	mount();
	await click("Resolve all 2");
	await click("Keep Trakt for all 2", await dialog());
	await title("All caught up");
	expect(resolve).toHaveBeenCalledWith(
		"Alien",
		expect.objectContaining({ allRatings: true, selection: "Alien,Brazil" }),
	);
});

it("keeps the bulk dialog open with the reason when the number changed", async () => {
	mount();
	await click(/^Ratings/);
	resolve.mockRejectedValueOnce(new Error("This now covers 3 items."));
	await click("Resolve all 2");
	await click("Keep Trakt for all 2", await dialog());
	expect((await screen.findByRole("alert")).textContent).toBe(
		"This now covers 3 items.",
	);
	expect(screen.getByRole("dialog")).toBeTruthy();
});

it("ignores one item right away and brings it back with Undo", async () => {
	mount();
	await title("Alien");
	await click("Ignore this item");
	await title("Brazil");
	expect(screen.getByText("Alien is ignored and won’t sync.")).toBeTruthy();
	expect(screen.getByText(/^2 left\./)).toBeTruthy();
	await click("Undo");
	await title("Alien");
	expect(resolve).toHaveBeenLastCalledWith("Alien", { action: "undo" });
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("asks before ignoring everything", async () => {
	mount();
	await title("Alien");
	const more = screen.getByRole("button", { name: "More options" });
	more.focus();
	fireEvent.keyDown(more, { key: "Enter" });
	fireEvent.click(
		await screen.findByRole("menuitem", { name: "Ignore all 3 items" }),
	);
	expect(resolve).not.toHaveBeenCalled();
	await click("Ignore 3 items", await dialog());
	await title("All caught up");
	expect(resolve).toHaveBeenCalledWith("Alien", {
		action: "ignore",
		applyToAll: true,
		expectedCount: 3,
	});
});

it("ends with what happens next", async () => {
	queue = [rating("Alien")];
	mount();
	await click("Keep 3 stars");
	await click("Replace Rating", await dialog());
	await title("All caught up");
	expect(screen.getByText(/applied on the next Trakt sync/)).toBeTruthy();
});

it("says there was nothing to do when the queue was empty", async () => {
	queue = [];
	mount();
	expect(await screen.findByText("Nothing needs your attention.")).toBeTruthy();
});

it("retries without a confirmation and does not count it as done", async () => {
	mount();
	await click("Check again");
	await title("Brazil");
	expect(resolve).toHaveBeenCalledWith("Alien", { action: "retry" });
	expect(screen.getByText(/check this again on the next Trakt/)).toBeTruthy();
	expect(screen.getByText(/^2 left\./)).toBeTruthy();
});

it("suggests titles and names the chosen one before saving", async () => {
	queue = [
		rating("Monster", {
			kind: "watch",
			recovery: "retry",
			issue: "Choose a TMDB match for this title.",
			opnshelf: undefined,
			remote: { ...record("Monster", "2024-02-08T19:00:00Z"), mediaId: null },
		}),
	];
	mount();
	expect(await screen.findByText("Which title is this?")).toBeTruthy();
	fireEvent.click(await screen.findByText("Monster (2023)"));
	const confirm = await dialog();
	expect(confirm.getByText("Is it Monster (2023)?")).toBeTruthy();
	await click("Use this title", confirm);
	await waitFor(() =>
		expect(resolve).toHaveBeenCalledWith("Monster", {
			action: "match",
			mediaId: "121",
		}),
	);
});

it("sends an unconfirmed Review again only after the User looked", async () => {
	queue = [
		rating("Heat", { kind: "review", recovery: "verify", remote: undefined }),
	];
	mount();
	expect(await screen.findByText("Not confirmed yet")).toBeTruthy();
	await click("It’s not on Trakt, send it again");
	const confirm = await dialog();
	const send = confirm.getByRole("button", { name: "Send again" });
	expect(send).toHaveProperty("disabled", true);
	fireEvent.click(
		confirm.getByRole("checkbox", {
			name: "I looked on Trakt and this Review isn’t there.",
		}),
	);
	fireEvent.click(send);
	await waitFor(() =>
		expect(resolve).toHaveBeenCalledWith("Heat", {
			action: "opnshelf",
			confirmedRemoteMissing: true,
		}),
	);
});

it("syncs an incomplete List after naming what it removes", async () => {
	queue = [
		rating("Noir", {
			kind: "list",
			recovery: "retry",
			missingItems: 1,
			listVersion: "reviewed",
			removals: ["Heat"],
		}),
	];
	mount();
	await click("Sync without the missing item");
	const confirm = await dialog();
	expect(confirm.getByText("Heat")).toBeTruthy();
	await click("Sync and remove 1 title", confirm);
	await waitFor(() =>
		expect(resolve).toHaveBeenCalledWith("Noir", {
			action: "acceptMissing",
			listVersion: "reviewed",
		}),
	);
});

it("only lets a disconnected User ignore", async () => {
	mount({ status: "disconnected" });
	await title("Alien");
	expect(screen.getByText(/^Reconnect Trakt to decide/)).toBeTruthy();
	expect(screen.queryByRole("button", { name: /^Keep/ })).toBeNull();
	expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
	expect(screen.getByRole("button", { name: "Ignore this item" })).toBeTruthy();
});

it("disables the current item while the next one loads", async () => {
	mount();
	await title("Alien");
	expect(screen.getByText("1 of 3")).toBeTruthy();
	let finish = () => {};
	issues.mockImplementationOnce(
		(query) =>
			new Promise((done) => {
				finish = () => done(answer(query));
			}),
	);
	await click("Skip for now");
	await screen.findByText("Loading item 2…");
	expect(
		screen
			.getByRole("heading", { name: "Alien", hidden: true })
			.closest("[inert]"),
	).not.toBeNull();
	for (const name of ["Previous", "Skip for now"])
		expect(screen.getByRole("button", { name })).toHaveProperty(
			"disabled",
			true,
		);
	finish();
	await title("Brazil");
	expect(document.querySelector("[inert]")).toBeNull();
});

it("keeps the item and the navigation when the next one fails to load", async () => {
	mount();
	await title("Alien");
	issues.mockRejectedValueOnce(new Error("offline"));
	await click("Skip for now");
	await screen.findByText("Couldn’t load item 2");
	expect(document.querySelector("[inert]")).not.toBeNull();
	await click("Load again");
	await title("Brazil");
	expect(document.querySelector("[inert]")).toBeNull();
});

it("keeps a saved choice blocked until a refresh succeeds", async () => {
	mount();
	await title("Alien");
	issues.mockRejectedValueOnce(new Error("offline"));
	await click("Ignore this item");
	await screen.findByText("Saved. Refreshing items…");
	await click("Ignore this item");
	expect(resolve).toHaveBeenCalledTimes(1);
	await click("Load again");
	await title("Brazil");
	expect(screen.queryByText("Saved. Refreshing items…")).toBeNull();
});

it("keeps an item blocked while it saves, also after leaving and returning", async () => {
	mount();
	await title("Alien");
	let finish = () => {};
	resolve.mockImplementationOnce(
		(id, body) =>
			new Promise((done) => {
				finish = () => {
					settle(id, body);
					done({} as SyncStatusDto);
				};
			}),
	);
	await click("Keep 4 stars");
	const confirm = await dialog();
	await click("Replace Rating", confirm);
	await waitFor(() => expect(confirm.queryByText("Cancel")).toBeNull());
	fireEvent.click(confirm.getAllByText("Close")[0]);
	expect(await screen.findByText("Saving…")).toBeTruthy();
	await click("Skip for now");
	await title("Brazil");
	expect(screen.queryByText("Saving…")).toBeNull();
	await click("Previous");
	await title("Alien");
	expect(screen.getByText("Saving…")).toBeTruthy();
	expect(screen.getByRole("button", { name: "Keep 3 stars" })).toHaveProperty(
		"disabled",
		true,
	);
	finish();
	await title("Brazil");
});

it("ignores a page that was requested before the choice was saved", async () => {
	mount();
	await title("Alien");
	let finishEarly = () => {};
	const old = answer({ view: "attention", page: 1, pageSize: 1 });
	issues.mockImplementationOnce(
		() =>
			new Promise((done) => {
				finishEarly = () => done(old);
			}),
	);
	void refresh();
	await waitFor(() => expect(issues).toHaveBeenCalledTimes(2));
	await click("Ignore this item");
	await title("Brazil");
	finishEarly();
	await new Promise((done) => setTimeout(done, 10));
	expect(await title("Brazil")).toBeTruthy();
});

it("restores one ignored item or all of them", async () => {
	queue = [
		rating("Alien", { ignored: true }),
		rating("Brazil", { ignored: true }),
		rating("Contact", { ignored: true }),
	];
	mount({}, true);
	await click("Restore Brazil");
	await screen.findByText("Brazil is back in Needs attention.");
	expect(resolve).toHaveBeenCalledWith("Brazil", { action: "undo" });
	await click("Restore all 2");
	await screen.findByText("No ignored items.");
	expect(resolve).toHaveBeenLastCalledWith("Alien", {
		action: "undo",
		applyToAll: true,
		expectedCount: 2,
	});
});
