import { createRequire } from "node:module";
import {
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationIssuesDto,
	type IntegrationResolveDto,
	integrationChoiceState,
	type SyncStatusDto,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntegrationSyncManager } from "./IntegrationSyncManager";

const require = createRequire(import.meta.url);
const pngLoader = require.extensions[".png"];
require.extensions[".png"] = (module) => {
	// biome-ignore lint/suspicious/noExportsInTest: Stub Metro's image loader for the component's native require.
	module.exports = "icon.png";
};
afterAll(() => {
	if (pngLoader) require.extensions[".png"] = pngLoader;
	else delete require.extensions[".png"];
});

const announce = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
vi.mock("react-native-keyboard-controller", () => ({}));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({}));
vi.mock("react-native", () => ({
	AccessibilityInfo: {
		announceForAccessibilityWithOptions: announce,
		sendAccessibilityEvent: vi.fn(),
	},
	Platform: { OS: "ios" },
	View: "view",
	Text: "text",
	Pressable: "pressable",
	ScrollView: "scrollview",
	Switch: "switch",
	Modal: "modal",
	StatusBar: { currentHeight: 0 },
	useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
vi.mock("@/lib/posthog", () => ({ posthog: { capture: vi.fn() } }));
vi.mock("expo-router", () => ({
	Link: "link",
	useRouter: () => ({ push, dismissTo: vi.fn() }),
}));
vi.mock("expo-image", () => ({ Image: "image" }));
vi.mock("expo-web-browser", () => ({}));
vi.mock("lucide-react-native", () => ({
	AlertTriangle: "icon",
	ArrowLeft: "icon",
	ArrowRight: "icon",
	ArrowLeftRight: "icon",
	Check: "icon",
	Ellipsis: "icon",
	X: "icon",
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ runAuthorizationUrl: vi.fn() }),
}));
vi.mock("@/lib/auth-handoff", () => ({ beginHandoff: async () => null }));
vi.mock("@/components/settings/permission-request", () => ({
	usePermissionRequest: () => vi.fn(),
}));
vi.mock("@/components/MatchPicker", () => ({ MatchPicker: "matchpicker" }));
vi.mock("@/components/detail/StarRating", () => ({ StarRating: "stars" }));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: "poster" }));
vi.mock("@/components/integrations/IntegrationMark", () => ({
	IntegrationMark: "icon",
}));

const RATING = "Both services have different Ratings. Choose which to use.";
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
let queue: IntegrationIssueDto[];
let status: Partial<SyncStatusDto>;
type Query = Parameters<IntegrationDefinition["api"]["issues"]>[0];
const answer = (query: Query) => {
	const items = queue.filter(
		(item) =>
			item.ignored === (query.view === "ignored") &&
			(!query.group || (query.group === "ratings") === (item.issue === RATING)),
	);
	const attention = queue.filter((item) => !item.ignored);
	const ratings = attention.filter((item) => item.issue === RATING).length;
	const at = items.findIndex((item) => item.id === query.itemId);
	const page =
		query.pageSize > 1
			? 1
			: at >= 0
				? at + 1
				: Math.max(1, Math.min(query.page, items.length));
	return {
		items: query.pageSize > 1 ? items : items.slice(page - 1, page),
		groups: {
			watchDates: 0,
			ratings,
			lists: 0,
			other: attention.length - ratings,
		},
		...(query.group ? { selection: items.map((i) => i.id).join() } : {}),
		total: items.length,
		page,
		totalPages: query.pageSize > 1 ? 1 : items.length,
		hasPreviousPage: page > 1,
		hasNextPage: page < items.length,
	} as unknown as IntegrationIssuesDto;
};
const issues = vi.fn(async (query: Query) => answer(query));
const settle = (id: string, body: IntegrationResolveDto) => {
	const covers = (item: IntegrationIssueDto) =>
		body.applyToAll || (body.allRatings && item.issue === RATING)
			? true
			: item.id === id;
	queue =
		body.action === "ignore" || body.action === "undo"
			? queue.map((item) =>
					covers(item) ? { ...item, ignored: body.action === "ignore" } : item,
				)
			: queue.filter((item) => !covers(item));
};
const resolve = vi.fn(async (id: string, body: IntegrationResolveDto) => {
	settle(id, body);
	return {} as SyncStatusDto;
});
const integration: IntegrationDefinition = {
	...TRAKT_INTEGRATION,
	api: {
		...TRAKT_INTEGRATION.api,
		status: async () =>
			({
				configured: true,
				status: "active",
				syncState: "idle",
				direction: "both",
				remaining: 0,
				needsAttention: 3,
				ignored: 0,
				...status,
			}) as unknown as SyncStatusDto,
		issues,
		resolve,
		matches: async () => [
			{ tmdbId: "121", mediaType: "movie", title: "Monster", year: 2023 },
		],
	},
};
let renderer: ReactTestRenderer;
let client: QueryClient;
/** A request that settles when the test says so. */
function held<T>() {
	let settle = { resolve: (_: T) => {}, reject: (_: Error) => {} };
	const promise = new Promise<T>((resolve, reject) => {
		settle = { resolve, reject };
	});
	return { promise, ...settle };
}
/** `act` runs effects when it ends, so requests they start need another one. */
async function settled(work = () => {}) {
	await act(async () => work());
	for (let round = 0; round < 4; round++)
		await act(() => new Promise<void>((done) => setTimeout(done, 5)));
}
const text = (node: unknown): string =>
	typeof node === "string"
		? node
		: Array.isArray(node)
			? node.map(text).join("")
			: node && typeof node === "object" && "children" in node
				? text(node.children)
				: "";
const output = () => text(renderer.toJSON());
const item = () => renderer.root.findByProps({ testID: "sync-review-item" });
/** The last match is the one in an open sheet. */
const button = (label: string) => {
	const parent = renderer.root
		.findAll((node) => node.type === "text" && text(node.props) === label)
		.at(-1)?.parent;
	if (!parent) throw new Error(`Missing ${label}`);
	return parent;
};
const press = (label: string) => settled(() => button(label).props.onPress());
const mount = (showIgnored = false) =>
	settled(() => {
		renderer = create(
			<QueryClientProvider client={client}>
				<IntegrationSyncManager
					integration={integration}
					issuesOnly
					showIgnored={showIgnored}
				/>
			</QueryClientProvider>,
		);
	});

beforeEach(() => {
	vi.clearAllMocks();
	status = {};
	queue = [rating("Alien"), rating("Brazil"), rating("Contact")];
	client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
});
afterEach(() => {
	act(() => renderer.unmount());
	client.clear();
});

it("names the exact change, then shows the next item and announces the save", async () => {
	await mount();
	expect(output()).toContain("1 of 3");
	await press("Keep 4 stars");
	expect(output()).toContain("Replace the Rating on Trakt?");
	expect(output()).toContain("3 stars → 4 stars");
	expect(resolve).not.toHaveBeenCalled();
	await press("Replace Rating");
	expect(resolve).toHaveBeenCalledWith("Alien", { action: "opnshelf" });
	expect(output()).toContain("2 left, 1 done.");
	expect(output()).toContain("Which Rating do you want to keep?");
	expect(item().findAllByProps({ children: "Brazil" }).length).toBeGreaterThan(
		0,
	);
	expect(announce).toHaveBeenCalledWith("Saved. Trakt gets 4 stars.", {
		queue: true,
	});
});

it("settles a whole group with the number that was shown", async () => {
	queue = [
		...queue,
		rating("Dune", { kind: "review", issue: "Choose which version to keep." }),
	];
	await mount();
	await press("Ratings");
	await press("Resolve all 3");
	expect(output()).toContain("Which Ratings are right?");
	await press("Keep Trakt for all 3");
	expect(resolve).toHaveBeenCalledWith("Alien", {
		action: "remote",
		allRatings: true,
		expectedCount: 3,
		selection: "Alien,Brazil,Contact",
	});
	expect(output()).toContain("1 left, 3 done.");
	expect(output()).toContain("Dune");
});

it("settles all of the only group without a filter", async () => {
	await mount();
	await press("Resolve all 3");
	await press("Keep Trakt for all 3");
	expect(output()).toContain("All caught up");
});

it("ignores one item right away and brings it back with Undo", async () => {
	await mount();
	await press("Ignore this item");
	expect(output()).toContain("Alien is ignored and won’t sync.");
	await press("Undo");
	expect(resolve).toHaveBeenLastCalledWith("Alien", { action: "undo" });
	expect(output()).toContain("1 of 3");
});

it("asks before ignoring everything and ends with what happens next", async () => {
	await mount();
	const more = renderer.root.findByProps({
		accessibilityLabel: "More options",
	});
	await settled(() => more.props.onPress());
	await press("Ignore all 3 items");
	expect(resolve).not.toHaveBeenCalled();
	await press("Ignore 3 items");
	expect(resolve).toHaveBeenCalledWith("Alien", {
		action: "ignore",
		applyToAll: true,
		expectedCount: 3,
	});
	expect(output()).toContain("All caught up");
});

it("sends an unconfirmed Review again only after the User looked", async () => {
	queue = [
		rating("Heat", { kind: "review", recovery: "verify", remote: undefined }),
	];
	await mount();
	await press("It’s not on Trakt, send it again");
	expect(button("Send again").props.disabled).toBe(true);
	const check = renderer.root.findByProps({
		accessibilityLabel: "I looked on Trakt and this Review isn’t there.",
	});
	await settled(() => check.props.onValueChange(true));
	await press("Send again");
	expect(resolve).toHaveBeenCalledWith("Heat", {
		action: "opnshelf",
		confirmedRemoteMissing: true,
	});
});

it("confirms a title from the search before saving it", async () => {
	queue = [
		rating("Monster", {
			kind: "watch",
			recovery: "retry",
			issue: "Choose a TMDB match for this title.",
			opnshelf: undefined,
			remote: { ...record("Monster", "2024-02-08T19:00:00Z"), mediaId: null },
		}),
	];
	await mount();
	expect(output()).toContain("Monster (2023)");
	await press("Search for another title");
	const picker = renderer.root.find(
		(node) => (node.type as unknown) === "matchpicker",
	);
	await settled(() =>
		picker.props.onPick({ tmdbId: "7", title: "Monsters", year: 2010 }),
	);
	expect(output()).toContain("Is it Monsters (2010)?");
	await press("Use this title");
	expect(resolve).toHaveBeenCalledWith("Monster", {
		action: "match",
		mediaId: "7",
	});
});

it("only lets a disconnected User ignore", async () => {
	status = { status: "disconnected" };
	await mount();
	expect(output()).toContain("Reconnect Trakt to decide");
	expect(output()).not.toContain("Keep 4 stars");
	expect(output()).toContain("Ignore this item");
});

it("opens ignored items as their own screen and restores them", async () => {
	status = { ignored: 2 };
	await mount();
	await press("Ignored (2)");
	expect(push).toHaveBeenCalledWith({
		pathname: "/integrations/[provider]/attention",
		params: { provider: "trakt", view: "ignored" },
	});
	act(() => renderer.unmount());
	queue = queue.map((item) => ({ ...item, ignored: true }));
	await mount(true);
	const restore = renderer.root.findByProps({
		accessibilityLabel: "Restore Brazil",
	});
	await settled(() => restore.props.onPress());
	expect(output()).toContain("Brazil is back in Needs attention.");
	await press("Restore all 2");
	expect(resolve).toHaveBeenLastCalledWith("Alien", {
		action: "undo",
		applyToAll: true,
		expectedCount: 2,
	});
	expect(output()).toContain("No ignored items.");
});

it("disables the current item and says so while the next one loads", async () => {
	await mount();
	const next = held<IntegrationIssuesDto>();
	issues.mockImplementationOnce(() => next.promise);
	await press("Skip for now");
	expect(output()).toContain("Loading item 2…");
	expect(announce).toHaveBeenCalledWith("Loading item 2…", { queue: true });
	expect(item().props).toMatchObject({
		pointerEvents: "none",
		accessibilityElementsHidden: true,
	});
	await settled(() =>
		next.resolve(answer({ view: "attention", page: 2, pageSize: 1 })),
	);
	expect(output()).toContain("2 of 3");
	expect(item().props.pointerEvents).toBe("auto");
});

it("keeps the item and the navigation when the next one fails to load", async () => {
	await mount();
	issues.mockRejectedValueOnce(new Error("offline"));
	await press("Skip for now");
	expect(output()).toContain("Couldn’t load item 2");
	expect(output()).toContain("Alien");
	expect(item().props.pointerEvents).toBe("none");
	await press("Load again");
	expect(output()).toContain("2 of 3");
});

it("keeps an item blocked while it saves, also after leaving and returning", async () => {
	await mount();
	const save = held<SyncStatusDto>();
	resolve.mockImplementationOnce(() => save.promise);
	await press("Ignore this item");
	expect(announce).toHaveBeenCalledWith("Saving…", { queue: true });
	await press("Skip for now");
	expect(output()).not.toContain("Saving…");
	await press("Previous");
	expect(output()).toContain("Saving…");
	expect(button("Ignore this item").props.disabled).toBe(true);
	await settled(() => save.resolve({} as SyncStatusDto));
	expect(output()).not.toContain("Saving…");
	expect(button("Ignore this item").props.disabled).toBe(false);
});

it("keeps a saved choice blocked until a refresh succeeds", async () => {
	await mount();
	issues.mockRejectedValueOnce(new Error("offline"));
	await press("Ignore this item");
	expect(output()).toContain("Saved. Refreshing items…");
	expect(button("Ignore this item").props.disabled).toBe(true);
	await press("Load again");
	expect(output()).not.toContain("Saved. Refreshing items…");
	expect(button("Ignore this item").props.disabled).toBe(false);
});

it("only marks items that a choice for several items covers", () => {
	const choices = [
		{
			status: "pending",
			variables: { id: "list", body: { action: "remote" as const } },
		},
		{
			status: "success",
			data: 1,
			variables: {
				id: "other",
				body: { action: "remote" as const, allRatings: true },
			},
		},
	];
	const progress = (item: Partial<IntegrationIssueDto>) =>
		integrationChoiceState(choices, { ...rating("rating"), ...item }, 0)
			.progress;
	expect(progress({})).toBe("Saved. Refreshing items…");
	expect(progress({ ignored: true })).toBeNull();
	expect(progress({ kind: "list", id: "unrelated" })).toBeNull();
	// A newer choice for all Ratings does not hide the one still being saved.
	expect(progress({ kind: "list", id: "list" })).toBe("Saving…");
});
