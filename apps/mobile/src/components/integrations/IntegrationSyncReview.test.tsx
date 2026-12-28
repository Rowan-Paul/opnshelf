import {
	type IntegrationDefinition,
	type IntegrationIssueDto,
	type IntegrationIssuesDto,
	integrationChoiceState,
	type SyncStatusDto,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntegrationSyncManager } from "./IntegrationSyncManager";

const announce = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({
	AccessibilityInfo: { announceForAccessibility: announce },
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
vi.mock("expo-router", () => ({ Link: "link" }));
vi.mock("expo-image", () => ({ Image: "image" }));
vi.mock("expo-web-browser", () => ({}));
vi.mock("lucide-react-native", () => ({
	AlertTriangle: "icon",
	ArrowLeft: "icon",
	ArrowRight: "icon",
	ArrowLeftRight: "icon",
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
vi.mock("@/components/integrations/IntegrationMark", () => ({
	IntegrationMark: "icon",
}));

const page = (number: number) =>
	({
		items: [
			{
				id: `item-${number}`,
				kind: "watch",
				ignored: false,
				recovery: "choose",
				issue: "Both services changed this Watch.",
				opnshelf: { title: `Fixture ${number}`, displayValue: "2020-01-01" },
				candidates: [],
			},
		],
		total: 2,
		page: number,
		totalPages: 2,
		hasPreviousPage: number > 1,
		hasNextPage: number < 2,
	}) as unknown as IntegrationIssuesDto;
const issues = vi.fn(async (query: { page?: number }) => page(query.page ?? 1));
const resolve = vi.fn(async () => ({}) as SyncStatusDto);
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
				needsAttention: 2,
				ignored: 0,
			}) as unknown as SyncStatusDto,
		issues,
		resolve,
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
	for (let round = 0; round < 3; round++)
		await act(() => new Promise<void>((done) => setTimeout(done, 5)));
}
const output = () => JSON.stringify(renderer.toJSON());
const item = () => renderer.root.findByProps({ testID: "sync-review-item" });
const button = (label: string) => {
	const parent = renderer.root.find(
		(node) => node.type === "text" && node.props.children === label,
	).parent;
	if (!parent) throw new Error(`Missing ${label}`);
	return parent;
};
const press = (label: string) => settled(() => button(label).props.onPress());

beforeEach(async () => {
	vi.clearAllMocks();
	client = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	await settled(() => {
		renderer = create(
			<QueryClientProvider client={client}>
				<IntegrationSyncManager
					integration={integration}
					embedded={false}
					issuesOnly
				/>
			</QueryClientProvider>,
		);
	});
	expect(output()).toContain("Item 1 of 2");
});
afterEach(() => {
	act(() => renderer.unmount());
	client.clear();
});

it("disables the current item and says so while the next one loads", async () => {
	const next = held<IntegrationIssuesDto>();
	issues.mockImplementationOnce(() => next.promise);
	await press("Next");
	expect(output()).toContain("Loading item 2 of 2…");
	expect(announce).toHaveBeenCalledWith("Loading item 2 of 2…");
	expect(item().props).toMatchObject({
		pointerEvents: "none",
		accessibilityElementsHidden: true,
	});
	await settled(() => next.resolve(page(2)));
	expect(output()).toContain("Item 2 of 2");
	expect(item().props.pointerEvents).toBe("auto");
});

it("keeps the item and the navigation when the next one fails to load", async () => {
	issues.mockRejectedValueOnce(new Error("offline"));
	await press("Next");
	expect(output()).toContain("Couldn’t load item 2");
	expect(output()).toContain("Fixture 1");
	expect(item().props.pointerEvents).toBe("none");
	await press("Try again");
	expect(output()).toContain("Item 2 of 2");
});

it("keeps an item blocked while it saves, also after leaving and returning", async () => {
	const save = held<SyncStatusDto>();
	resolve.mockImplementationOnce(() => save.promise);
	await press("Ignore this item");
	expect(announce).toHaveBeenCalledWith("Saving…");
	await press("Next");
	expect(output()).not.toContain("Saving…");
	await press("Previous");
	expect(output()).toContain("Saving…");
	expect(button("Ignore this item").props.disabled).toBe(true);
	await settled(() => save.resolve({} as SyncStatusDto));
	expect(output()).not.toContain("Saving…");
	expect(button("Ignore this item").props.disabled).toBe(false);
});

it("keeps a saved choice blocked until a refresh succeeds", async () => {
	issues.mockRejectedValueOnce(new Error("offline"));
	await press("Ignore this item");
	expect(output()).toContain("Saved. Refreshing items…");
	expect(button("Ignore this item").props.disabled).toBe(true);
	await press("Try again");
	expect(output()).not.toContain("Saved. Refreshing items…");
	expect(button("Ignore this item").props.disabled).toBe(false);
});

it("ignores a page that was requested before the choice was saved", async () => {
	const save = held<SyncStatusDto>();
	resolve.mockImplementationOnce(() => save.promise);
	await press("Ignore this item");
	await press("Next");
	const early = held<IntegrationIssuesDto>();
	const fresh = held<IntegrationIssuesDto>();
	issues
		.mockImplementationOnce(() => early.promise)
		.mockImplementationOnce(() => fresh.promise);
	await press("Previous");
	await settled(() => save.resolve({} as SyncStatusDto));
	await settled(() => early.resolve(page(1)));
	expect(item().props.pointerEvents).toBe("none");
	await settled(() => fresh.resolve(page(1)));
	expect(output()).toContain("Item 1 of 2");
	expect(button("Ignore this item").props.disabled).toBe(false);
});

it("only marks items that a choice for several items covers", () => {
	const rating = {
		id: "rating",
		kind: "rating",
		ignored: false,
		issue: "Both services have different Ratings. Choose which to use.",
	} as IntegrationIssueDto;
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
		integrationChoiceState(choices, { ...rating, ...item }, 0).progress;
	expect(progress({})).toBe("Saved. Refreshing items…");
	expect(progress({ ignored: true })).toBeNull();
	expect(progress({ kind: "list", id: "unrelated" })).toBeNull();
	// A newer choice for all Ratings does not hide the one still being saved.
	expect(progress({ kind: "list", id: "list" })).toBe("Saving…");
});
