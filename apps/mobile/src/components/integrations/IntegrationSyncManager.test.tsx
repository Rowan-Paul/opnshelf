import { createRequire } from "node:module";
import {
	BINGERS_INTEGRATION,
	POPFEED_INTEGRATION,
	TRAKT_INTEGRATION,
} from "@opnshelf/api";
import { Modal, Pressable } from "react-native";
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

vi.mock("@/lib/posthog", () => ({
	posthog: { capture: (...args: unknown[]) => mocks.capture(...args) },
}));

const mocks = vi.hoisted(() => ({
	capture: vi.fn(),
	mutate: vi.fn(),
	active: false,
	disconnected: false,
	issues: false,
	uncertain: false,
	candidate: false,
	unmatched: false,
	syncState: "idle",
	missing: false,
	loadingNext: false,
	pending: false,
	resolved: undefined as
		| ((data: unknown, choice: unknown) => Promise<void>)
		| undefined,
	invalidate: vi.fn(async () => {}),
}));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<typeof import("@opnshelf/api")>()),
}));
vi.mock("@tanstack/react-query", () => ({
	keepPreviousData: (data: unknown) => data,
	useQuery: ({ queryKey }: { queryKey: string[] }) =>
		queryKey?.includes("issues")
			? {
					isPlaceholderData: mocks.loadingNext,
					data: {
						items:
							queryKey.at(-2) === "ignored"
								? [
										{
											id: "one",
											kind: "watch",
											ignored: true,
											issue: "Ignored fixture",
											opnshelf: {
												title: "Fixture",
												mediaType: "episode",
												season: 2,
												episode: 3,
												displayValue: "2020-01-01",
											},
											candidates: [],
										},
									]
								: mocks.candidate
									? [
											{
												id: "one",
												kind: "watch",
												ignored: false,
												recovery: "retry",
												issue: "Possible duplicate",
												remote: {
													title: "Fixture",
													mediaId: mocks.unmatched ? null : "1",
													mediaType: "episode",
													season: 2,
													episode: 3,
													displayValue: "2026-10-18T19:55:00Z",
												},
												candidates: [
													{
														key: "existing",
														title: "Fixture",
														mediaType: "episode",
														season: 2,
														episode: 3,
														displayValue: "2026-10-18T19:53:00Z",
													},
												],
											},
										]
									: mocks.uncertain
										? [
												{
													id: "one",
													kind: "review",
													recovery: "verify",
													ignored: false,
													issue: "Unconfirmed creation",
													opnshelf: {
														title: "Fixture",
														displayValue: "Review",
													},
													...(mocks.missing && {
														kind: "list",
														recovery: "retry",
														missingItems: 1,
														listVersion: "reviewed",
														removals: ["Heat"],
													}),
													candidates: [],
												},
											]
										: [],
						total: queryKey.at(-2) === "ignored" || mocks.uncertain ? 1 : 0,
						page: 1,
						totalPages: 1,
						hasPreviousPage: false,
						hasNextPage: false,
					},
				}
			: {
					data: {
						configured: true,
						username: "fixture",
						status: mocks.disconnected
							? "disconnected"
							: mocks.active
								? "active"
								: "paused",
						syncState: mocks.syncState,
						direction: "both",
						watches: true,
						ratings: true,
						historyScope: "all",
						publicationConsent: mocks.active,
						remaining: 0,
						needsAttention: mocks.issues ? 1 : 0,
						ignored: 0,
					},
				},
	useMutation: (options: {
		mutationKey?: string[];
		onSuccess?: typeof mocks.resolved;
	}) => {
		const resolves = options.mutationKey?.at(-1) === "resolve";
		if (resolves) mocks.resolved = options.onSuccess;
		return { mutate: mocks.mutate, isPending: resolves && mocks.pending };
	},
	useQueryClient: () => ({ invalidateQueries: mocks.invalidate }),
}));
vi.mock("react-native", () => ({
	View: "view",
	Text: "text",
	Pressable: "pressable",
	ScrollView: "scrollview",
	Switch: "switch",
	TextInput: "input",
	Modal: "modal",
	StatusBar: { currentHeight: 0 },
	useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));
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
const requestPermission = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/components/settings/permission-request", () => ({
	usePermissionRequest: () => requestPermission,
}));
vi.mock("@/components/MatchPicker", () => ({ MatchPicker: "matchpicker" }));
vi.mock("@/components/integrations/IntegrationMark", () => ({
	IntegrationMark: "icon",
}));

beforeEach(() => {
	mocks.active = false;
	mocks.disconnected = false;
	mocks.uncertain = false;
	mocks.missing = false;
	mocks.loadingNext = false;
	mocks.pending = false;
	mocks.candidate = false;
	mocks.unmatched = false;
	mocks.issues = false;
	mocks.syncState = "idle";
});
let renderer: ReactTestRenderer;
afterEach(() => {
	act(() => renderer.unmount());
	vi.clearAllMocks();
});
function mount(embedded = true, issuesOnly = false) {
	act(() => {
		renderer = create(
			<IntegrationSyncManager
				integration={TRAKT_INTEGRATION}
				embedded={embedded}
				issuesOnly={issuesOnly}
			/>,
		);
	});
}
function press(label: string) {
	const button = renderer.root.find(
		(node) => node.type === "text" && node.props.children === label,
	).parent;
	act(() => {
		button?.props.onPress();
	});
}

it("allows disconnecting before setup without enabling sync", () => {
	mount();
	press("Disconnect");
	expect(
		renderer.root.findAllByType(Modal).find((node) => node.props.visible)?.props
			.transparent,
	).toBe(true);
	const backdrop = renderer.root
		.findAllByType(Modal)
		.find((node) => node.props.visible)
		?.find(
			(node) =>
				node.type === Pressable &&
				node.props.accessibilityLabel === "Close confirmation",
		);
	act(() => backdrop?.props.onPress());
	expect(
		renderer.root.findAllByType(Modal).filter((node) => node.props.visible),
	).toHaveLength(0);
	expect(mocks.mutate).not.toHaveBeenCalled();
	press("Disconnect");
	press("Confirm disconnect");
	expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith(
		"disconnect",
		expect.anything(),
	);
});

it("selects one History option and includes it in the confirmation", () => {
	mount();
	const option = (label: string) =>
		renderer.root.find(
			(node) =>
				node.type === Pressable && node.props.accessibilityLabel === label,
		);
	const all = "All existing history and future changes";
	const future = "Future changes only";
	expect(option(all).props.accessibilityState.checked).toBe(true);
	expect(option(future).props.accessibilityState.checked).toBe(false);
	act(() => option(future).props.onPress());
	expect(option(all).props.accessibilityState.checked).toBe(false);
	expect(option(future).props.accessibilityState.checked).toBe(true);
	press("Enable sync");
	expect(
		renderer.root
			.findByType(Modal)
			.findAll(
				(node) => node.type === "text" && node.props.children === future,
			),
	).toHaveLength(1);
});

it("changes direction from a compact row before confirming", () => {
	mount();
	const option = (label: string) =>
		renderer.root.find(
			(node) =>
				node.type === Pressable && node.props.accessibilityLabel === label,
		);
	act(() => option("Opnshelf → Trakt").props.onPress());
	expect(option("Opnshelf → Trakt").props.accessibilityState.checked).toBe(
		true,
	);
	expect(option("Both directions").props.accessibilityState.checked).toBe(
		false,
	);
	press("Enable sync");
	expect(
		renderer.root
			.findByType(Modal)
			.findAll(
				(node) =>
					node.type === "text" && node.props.children === "Opnshelf → Trakt",
			),
	).toHaveLength(1);
	expect(mocks.mutate).not.toHaveBeenCalled();
});

it.each([
	"lists",
	"favorites",
	"notes",
	"library",
	"reviews",
] as const)("uses one publication acknowledgement for %s-only sync", (scope) => {
	mount();
	const toggle = (label: string, value: boolean) => {
		const control = renderer.root.find(
			(node) =>
				node.type === "switch" && node.props.accessibilityLabel === label,
		);
		act(() => control.props.onValueChange(value));
	};
	press("Choose records");
	toggle("Watch history", false);
	toggle("Ratings", false);
	toggle(
		{
			lists: "Custom Lists",
			favorites: "Favorites",
			notes: "Notes",
			library: "Library",
			reviews: "Reviews",
		}[scope],
		true,
	);
	if (scope === "lists") toggle("Watchlist", true);
	press("Enable sync");
	const confirm = () =>
		renderer.root.find(
			(node) =>
				node.type === "text" &&
				node.props.children === "Confirm and enable sync",
		).parent;
	expect(confirm()?.props.disabled).toBe(true);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "switch" &&
				node.props.accessibilityLabel.startsWith("I understand"),
		),
	).toHaveLength(1);
	const consent = renderer.root.find(
		(node) =>
			node.type === "switch" &&
			node.props.accessibilityLabel.startsWith("I understand that sync"),
	);
	act(() => consent.props.onValueChange(true));
	expect(confirm()?.props.disabled).toBe(false);
	press("Confirm and enable sync");
	expect(mocks.mutate).toHaveBeenCalledWith(
		expect.objectContaining({
			watches: false,
			ratings: false,
			lists: scope === "lists",
			watchlist: scope === "lists",
			favorites: scope === "favorites",
			notes: scope === "notes",
			library: scope === "library",
			reviews: scope === "reviews",
			contentPublicationConsent: true,
			listPublicationConsent: true,
		}),
	);
});

it("opens record choices separately and retains changes when closed", () => {
	mount();
	const notes = () =>
		renderer.root.findAll(
			(node) =>
				node.type === "switch" && node.props.accessibilityLabel === "Notes",
		);
	expect(notes()).toHaveLength(0);
	press("Choose records");
	act(() => notes()[0].props.onValueChange(true));
	press("Done");
	expect(notes()).toHaveLength(0);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" &&
				node.props.children === "Watch history, Ratings, Notes",
		),
	).not.toHaveLength(0);
	press("Choose records");
	expect(notes()[0].props.value).toBe(true);
	expect(mocks.mutate).not.toHaveBeenCalled();
});

it("shows the running worker instead of offering another Sync now request", () => {
	mocks.active = true;
	mocks.syncState = "running";
	mount();
	const status = renderer.root.find(
		(node) =>
			node.type === "text" &&
			node.props.children ===
				"Syncing with Trakt. You can keep using Opnshelf.",
	);
	expect(status.props.accessibilityLiveRegion).toBe("polite");
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" &&
				["Syncing with Trakt…", "Sync now"].includes(node.props.children),
		),
	).toHaveLength(0);
});

it("opens ignored items in a sheet and restores without replacing attention", () => {
	mocks.issues = true;
	mount(true, true);
	press("View ignored");
	expect(
		renderer.root.findAll(
			(node) => node.type === "text" && node.props.children === "Review item",
		),
	).toHaveLength(0);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" && node.props.children === "Fixture · S2E3",
		),
	).toHaveLength(1);
	expect(
		renderer.root.findAllByType(Modal).filter((node) => node.props.visible),
	).toHaveLength(1);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" && node.props.children === "Needs attention",
		),
	).toHaveLength(1);
	press("Restore item");
	expect(mocks.mutate).toHaveBeenCalledWith({ action: "undo" });
	press("Done");
	expect(
		renderer.root.findAllByType(Modal).filter((node) => node.props.visible),
	).toHaveLength(0);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" && node.props.children === "Needs attention",
		),
	).toHaveLength(1);
});

it.each([
	"Send after checking Trakt",
	"Remove from Opnshelf",
])("requires a Trakt check before %s", (label) => {
	mocks.active = true;
	mocks.issues = true;
	mocks.uncertain = true;
	mount(true, true);
	press(label);
	const modal = renderer.root.findByType(Modal);
	expect(modal.props.transparent).toBe(true);
	expect(modal.props.presentationStyle).toBeUndefined();
	const backdrop = renderer.root.find(
		(node) =>
			node.type === Pressable &&
			node.props.accessibilityLabel === "Close confirmation",
	);
	act(() => backdrop.props.onPress());
	expect(renderer.root.findAllByType(Modal)).toHaveLength(0);
	press(label);
	const confirm = () =>
		renderer.root.find(
			(node) =>
				node.type === "text" && node.props.children === "Confirm choice",
		).parent;
	expect(confirm()?.props.disabled).toBe(true);
	expect(mocks.mutate).not.toHaveBeenCalled();
	const toggle = renderer.root.find(
		(node) =>
			node.type === "switch" &&
			node.props.accessibilityLabel ===
				"I checked Trakt and confirmed this item is missing.",
	);
	act(() => toggle.props.onValueChange(true));
	expect(confirm()?.props.disabled).toBe(false);
	press("Confirm choice");
	expect(mocks.mutate).toHaveBeenCalledWith({
		action: label.startsWith("Send") ? "opnshelf" : "remote",
		confirmedRemoteMissing: true,
	});
});

it.each([
	false,
	true,
])("hides empty attention when disconnected (embedded: %s)", (embedded) => {
	mocks.disconnected = true;
	mount(embedded);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" && node.props.children === "Needs attention",
		),
	).toHaveLength(0);
});
it("keeps retained attention visible after disconnecting", () => {
	mocks.disconnected = true;
	mocks.issues = true;
	mount(false);
	expect(
		renderer.root.findAll(
			(node) =>
				node.type === "text" && node.props.children === "Needs attention",
		),
	).toHaveLength(1);
});

it("opens ignored items straight away when asked to", () => {
	act(() => {
		renderer = create(
			<IntegrationSyncManager
				integration={TRAKT_INTEGRATION}
				issuesOnly
				showIgnored
			/>,
		);
	});
	expect(
		renderer.root.findAllByType(Modal).filter((node) => node.props.visible),
	).toHaveLength(1);
	expect(JSON.stringify(renderer.toJSON())).toContain("Restore item");
});

it("puts items to review above the sync details and hides the card when there are none", () => {
	mocks.active = true;
	mocks.issues = true;
	mount(false);
	const headers = () =>
		renderer.root
			.findAll(
				(node) =>
					node.type === "text" && node.props.accessibilityRole === "header",
			)
			.map((node) => node.props.children);
	expect(headers().indexOf("Needs attention")).toBeGreaterThan(-1);
	expect(headers().indexOf("Needs attention")).toBeLessThan(
		headers().indexOf("What syncs"),
	);
	act(() => renderer.unmount());
	mocks.issues = false;
	mount(false);
	expect(headers()).not.toContain("Needs attention");
	expect(headers()).toContain("What syncs");
});

it("shows candidate details above a short link action", () => {
	mocks.candidate = true;
	mocks.issues = true;
	mount(true, true);
	const link = renderer.root.find(
		(node) => node.type === "text" && node.props.children === "Link this Watch",
	);
	expect(link.parent?.props.accessibilityHint).toContain("Fixture · S2E3");
	const text = JSON.stringify(renderer.toJSON());
	expect(text).toContain("Opnshelf");
	expect(text).toContain("Fixture · S2E3");
	press("Link this Watch");
	expect(mocks.mutate).not.toHaveBeenCalled();
	press("Confirm choice");
	expect(mocks.mutate).toHaveBeenCalledWith({
		action: "link",
		candidateKey: "existing",
	});
});

it("names the provider's title and the chosen title before confirming a match", () => {
	mocks.candidate = true;
	mocks.unmatched = true;
	mocks.issues = true;
	mount(true, true);
	press("Find the matching title");
	const picker = renderer.root.find(
		(node) => (node.type as unknown) === "matchpicker",
	);
	act(() =>
		picker.props.onPick({
			tmdbId: "121",
			mediaType: "show",
			title: "Chosen fixture",
			year: 2002,
		}),
	);
	const sheet = renderer.root
		.findAllByType(Modal)
		.find((node) => node.props.visible);
	const text = sheet
		?.findAll((node) => (node.type as unknown) === "text")
		.map((node) => node.props.children);
	expect(text).toContain("Fixture · S2E3");
	expect(text).toContain("Chosen fixture (2002)");
	press("Confirm choice");
	expect(mocks.mutate).toHaveBeenCalledWith({
		action: "match",
		mediaId: "121",
	});
});

it("asks for Popfeed write access before sending changes, with Popfeed's record types", () => {
	act(() => {
		renderer = create(
			<IntegrationSyncManager integration={POPFEED_INTEGRATION} embedded />,
		);
	});
	const radios = () =>
		renderer.root.findAll(
			(node) =>
				node.type === Pressable && node.props.accessibilityRole === "radio",
		);
	expect(
		radios()
			.map((node) => node.props.accessibilityLabel)
			.filter((label: string) => /→|Both/.test(label)),
	).toEqual(["Popfeed → Opnshelf", "Opnshelf → Popfeed", "Both directions"]);
	// The fixture status has no write access and syncs both ways.
	const texts = () =>
		renderer.root
			.findAll((node) => node.type === "text")
			.map((node) => node.props.children);
	expect(texts()).toContain("Allow Popfeed access");
	// The grant explains itself first; declining it starts nothing.
	press("Allow Popfeed access");
	expect(requestPermission).toHaveBeenCalledWith("popfeed");
	const enable = renderer.root.find(
		(node) =>
			node.type === Pressable &&
			node.props.accessibilityRole === "button" &&
			node.findAll((child) => child.props.children === "Enable sync").length >
				0,
	);
	expect(enable.props.disabled).toBe(true);
	act(() =>
		radios()
			.find((node) => node.props.accessibilityLabel === "Popfeed → Opnshelf")
			?.props.onPress(),
	);
	expect(texts()).not.toContain("Allow Popfeed access");
	press("Choose records");
	expect(
		renderer.root
			.findAll((node) => node.type === "switch")
			.map((node) => node.props.accessibilityLabel)
			.filter((label: string) => !label.startsWith("I understand")),
	).toEqual([
		"Watch history",
		"Ratings",
		"Watchlist",
		"Custom Lists",
		"Reviews",
	]);
});

it("connects Popfeed in place instead of opening a browser", () => {
	mocks.disconnected = true;
	act(() => {
		renderer = create(
			<IntegrationSyncManager integration={POPFEED_INTEGRATION} embedded />,
		);
	});
	press("Set up Popfeed Sync");
	expect(mocks.mutate).toHaveBeenCalledWith({ platform: "mobile" });
});

it("offers only incoming Bingers sync and explains subscription and history limits", () => {
	act(() => {
		renderer = create(
			<IntegrationSyncManager integration={BINGERS_INTEGRATION} embedded />,
		);
	});
	const directions = renderer.root
		.findAll(
			(node) =>
				node.type === Pressable && node.props.accessibilityRole === "radio",
		)
		.map((node) => node.props.accessibilityLabel)
		.filter((label: string) => /→|Both/.test(label));
	expect(directions).toEqual(["Bingers → Opnshelf"]);
	expect(JSON.stringify(renderer.toJSON())).toContain("Legend or Icon");
	expect(JSON.stringify(renderer.toJSON())).toContain(
		"Rewatches and episodes stay in Needs attention",
	);
});

it("syncs an incomplete List after naming what it removes", () => {
	mocks.uncertain = true;
	mocks.missing = true;
	mount(true, true);
	press("Sync without the missing item");
	expect(mocks.mutate).not.toHaveBeenCalled();
	const output = JSON.stringify(renderer.toJSON());
	expect(output).toContain("Trakt counts one more item");
	expect(output).toContain("Heat");
	press("Confirm choice");
	expect(mocks.mutate).toHaveBeenCalledWith({
		action: "acceptMissing",
		listVersion: "reviewed",
	});
});

it("shows that the next review item is loading and disables the current one", () => {
	mocks.active = true;
	mocks.uncertain = true;
	mount(false, true);
	const item = () => renderer.root.findByProps({ testID: "sync-review-item" });
	expect(item().props.pointerEvents).toBe("auto");
	expect(JSON.stringify(renderer.toJSON())).not.toContain("Loading item");
	mocks.loadingNext = true;
	act(() => renderer.unmount());
	mount(false, true);
	expect(JSON.stringify(renderer.toJSON())).toContain("Loading item 1 of 1…");
	expect(item().props).toMatchObject({
		pointerEvents: "none",
		accessibilityElementsHidden: true,
	});
});

it("says a choice is saved until the review items refresh", async () => {
	mocks.active = true;
	mocks.uncertain = true;
	mocks.pending = true;
	mount(false, true);
	const output = () => JSON.stringify(renderer.toJSON());
	expect(output()).toContain("Saving…");
	let finishRefresh = () => {};
	mocks.invalidate.mockImplementationOnce(
		() =>
			new Promise<void>((resolve) => {
				finishRefresh = resolve;
			}),
	);
	let done: Promise<void> | undefined;
	act(() => {
		done = mocks.resolved?.({}, { action: "retry" });
	});
	expect(output()).toContain("Saved. Refreshing items…");
	await act(async () => {
		finishRefresh();
		await done;
	});
	expect(output()).not.toContain("Saved. Refreshing items…");
});
