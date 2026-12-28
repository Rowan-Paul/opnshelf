import { listsControllerGetListQueryKey } from "@opnshelf/api";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	FakeListApi,
	json,
	testQueryClient,
	until,
} from "@/test/fake-list-api";
import { OwnListScreen } from "./OwnListScreen";

// The owner's List screen on the real hooks and a fake server: search, scroll
// loading, and Reorder when the List changes around it.

const mocks = vi.hoisted(() => ({
	toast: { error: vi.fn(), show: vi.fn(), success: vi.fn() },
	share: vi.fn(),
	leaving: { blocked: false, attempt: () => {} },
}));

vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: {},
	impactAsync: async () => {},
}));
vi.mock("expo-router", () => ({
	Stack: {
		Screen: ({ options }: { options: { headerRight?: () => ReactNode } }) =>
			options.headerRight?.() ?? null,
	},
	useFocusEffect: () => {},
	useLocalSearchParams: () => ({ slug: "mine" }),
	usePreventRemove: (blocked: boolean, attempt: () => void) => {
		Object.assign(mocks.leaving, { blocked, attempt });
	},
	useRouter: () => ({}),
}));
vi.mock("react-native", () => ({
	ActivityIndicator: "spinner",
	Pressable: "pressable",
	RefreshControl: "refresh",
	View: "view",
}));
vi.mock("react-native-keyboard-controller", () => ({
	KeyboardAvoidingView: "view",
}));
vi.mock("lucide-react-native", () => ({
	ArrowUpDown: "icon",
	List: "icon",
	ListOrdered: "reorder-icon",
	Pencil: "icon",
	Plus: "icon",
	Search: "icon",
	Share2: "share-icon",
	Trash2: "icon",
	X: "icon",
}));
vi.mock("@shopify/flash-list", async () => {
	const { createElement } = await import("react");
	return {
		FlashList: (props: Record<string, ReactNode> & { data: unknown[] }) =>
			createElement(
				"flash-list",
				props,
				props.ListHeaderComponent,
				props.data.length === 0 ? props.ListEmptyComponent : null,
				props.ListFooterComponent,
			),
	};
});
vi.mock("@/components/AppHeader", () => ({ HeaderBackButton: () => null }));
vi.mock("@/components/lists/AddItemsToListSheet", () => ({
	AddItemsToListSheet: () => null,
}));
vi.mock("@/components/lists/ListEditorSheet", () => ({
	ListEditorSheet: () => null,
}));
vi.mock("@/components/lists/ListInfoCard", () => ({
	ListInfoCard: () => null,
}));
vi.mock("@/components/lists/ListItemCard", () => ({
	ListItemCard: "list-item",
	getItemLabel: () => "",
}));
vi.mock("@/components/lists/ListSortSheet", () => ({
	ListSortSheet: "sort-sheet",
	sortLabel: () => "",
}));
vi.mock("./ListSortSheet", () => ({
	ListSortSheet: "sort-sheet",
	sortLabel: () => "",
}));
vi.mock("@/components/lists/ReorderableItemGrid", () => ({
	ReorderableItemGrid: "reorder-grid",
}));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/dialog", () => ({ useDialog: () => ({}) }));
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({
	KeyboardSheetModal: () => null,
}));
vi.mock("@/components/ui/skeletons", () => ({
	PosterGridSkeleton: "skeleton",
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty",
	ErrorState: "error",
	StaleDataNotice: "notice",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/components/ui/text-field", () => ({ TextField: "field" }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:alice" } }),
}));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/share-link", () => ({ shareLink: mocks.share }));
vi.mock("@/lib/use-debounce", () => ({ useDebounce: (v: string) => v }));
vi.mock("@/lib/use-media-card-columns", () => ({
	useMediaCardColumns: () => 3,
}));
vi.mock("@/lib/use-refresh", () => ({ useRefreshActiveQueries: () => ({}) }));
vi.mock("@/lib/use-show-progress", () => ({
	ShowProgressScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

let api: FakeListApi;
let client: QueryClient;
let view: ReactTestRenderer;

const find = (type: string) => view.root.findAllByType(type as never);
const grid = () => find("flash-list")[0].props;
const shown = () => grid().data.map((item: { id: string }) => item.id);
const draft = () =>
	find("reorder-grid")[0]?.props.items.map((item: { id: string }) => item.id);
const pressReorder = () =>
	act(async () => find("reorder-icon")[0].parent?.props.onPress());
const doneButton = () =>
	find("text").find((node) => node.props.children === "Done")?.parent?.props;
/** Does not wait for the check and the save it starts. */
const pressDone = () =>
	act(async () => {
		void doneButton()?.onPress();
	});
/** What a drag or an arrow does, also when its cell should ignore it. */
const move = (from: number, to: number) =>
	act(async () => find("reorder-grid")[0].props.onReorder(from, to));
const search = (text: string) =>
	act(async () => find("field")[0].props.onChangeText(text));
const remove = (index: number) =>
	act(async () => {
		const item = grid().data[index];
		grid().renderItem({ item }).props.children.props.onRemove(item);
	});
const reachEnd = () => act(async () => grid().onEndReached());
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const refresh = () =>
	act(async () => {
		void client.invalidateQueries({
			queryKey: listsControllerGetListQueryKey({ path: { slug: "mine" } }),
		});
	});

async function open(count: number, uri?: string) {
	api = new FakeListApi(count);
	if (uri) api.uri = uri;
	client = testQueryClient();
	await act(async () => {
		view = create(
			<QueryClientProvider client={client}>
				<OwnListScreen />
			</QueryClientProvider>,
		);
	});
	await until(() => expect(find("flash-list")).toHaveLength(1));
}
async function openReorder(count: number) {
	await open(count);
	await pressReorder();
	await until(() => expect(draft()).toEqual(api.ids));
	await settle();
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	act(() => view.unmount());
	client.clear();
	vi.unstubAllGlobals();
});

it("does not save a draft that still holds a removed item", async () => {
	await open(20);
	const finishRemoval = api.hold("remove");
	await remove(3);
	await pressReorder();
	await until(() => expect(draft()).toHaveLength(20));
	finishRemoval();
	await until(() => expect(api.ids).toHaveLength(19));
	await settle();

	await pressDone();
	await settle();
	expect(api.requests).not.toContain("save");
	expect(mocks.toast.error).toHaveBeenCalledOnce();
	expect(draft()).toEqual(api.ids);
	await pressDone();
	await settle();
	expect(api.requests).toContain("save");
});

it("does not overwrite an order that changed since the draft", async () => {
	await openReorder(20);
	api.ids = [...api.ids].reverse();
	await refresh();
	await settle();
	await pressDone();
	await settle();
	expect(api.requests).not.toContain("save");
	expect(draft()).toEqual(api.ids);
});

it("starts Reorder from a new read, not from items loaded before", async () => {
	await open(300);
	await search("Movie");
	await until(() => expect(shown()).toEqual(api.ids));
	api.ids = [...api.ids].reverse();
	await pressReorder();
	await until(() => expect(draft()).toEqual(api.ids));
	expect(api.requests).toEqual(["page 1", "full", "full"]);
});

it("notices a change made on another device when Done is pressed", async () => {
	await openReorder(20);
	api.ids = [...api.ids].reverse();
	await pressDone();
	await settle();
	expect(api.requests).not.toContain("save");
	expect(mocks.toast.error).toHaveBeenCalledOnce();
	expect(draft()).toEqual(api.ids);
});

it("does not overwrite an order saved between the check and the save", async () => {
	await openReorder(20);
	await move(0, 1);
	const arrive = api.hold("save");
	await pressDone();
	await until(() => expect(api.requests).toContain("save"));
	const newer = [...api.ids].reverse();
	api.ids = newer;
	arrive();
	await until(() => expect(draft()).toEqual(newer));
	await settle();
	expect(api.ids).toEqual(newer);
	expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining("This list changed"),
	);
	expect(mocks.toast.success).not.toHaveBeenCalled();

	await move(0, 1);
	const pressed = draft();
	await pressDone();
	await until(() => expect(api.ids).toEqual(pressed));
});

it("confirms its own save on a second Done when the first answer was lost", async () => {
	await openReorder(20);
	await move(0, 1);
	const pressed = draft();
	const next = api.intercept;
	api.intercept = async (name) => {
		if (name !== "save") return next(name);
		api.ids = pressed;
		return json({ statusCode: 502 }, 502);
	};
	await pressDone();
	await until(() => expect(mocks.toast.error).toHaveBeenCalledOnce());
	await settle();
	expect(draft()).toEqual(pressed);

	api.intercept = next;
	mocks.toast.error.mockClear();
	await pressDone();
	await until(() => expect(mocks.toast.success).toHaveBeenCalledOnce());
	expect(mocks.toast.error).not.toHaveBeenCalled();
	expect(api.ids).toEqual(pressed);
});

it("keeps the draft when the List is too long to save", async () => {
	await openReorder(20);
	await move(0, 1);
	const pressed = draft();
	const next = api.intercept;
	api.intercept = async (name) =>
		name === "save" ? json({ statusCode: 413 }, 413) : next(name);
	await pressDone();
	await until(() =>
		expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(
			"This list is too long to save a new order.",
		),
	);
	await settle();
	expect(draft()).toEqual(pressed);
	expect(mocks.leaving.blocked).toBe(false);
});

it("ignores moves while Done checks and saves", async () => {
	await openReorder(20);
	await move(0, 1);
	const pressed = draft();
	const finishCheck = api.hold("full");
	const finishSave = api.hold("save");
	await pressDone();
	expect(find("reorder-grid")[0].props.disabled).toBe(true);
	await move(5, 6);
	expect(draft()).toEqual(pressed);

	finishCheck();
	await until(() => expect(api.requests).toContain("save"));
	await move(5, 6);
	expect(draft()).toEqual(pressed);
	finishSave();
	await until(() => expect(draft()).toBeUndefined());
	expect(api.ids).toEqual(pressed);
});

it("checks and saves once when Done is tapped twice", async () => {
	await openReorder(20);
	await move(0, 1);
	const before = api.requests.length;
	const done = doneButton()?.onPress;
	await act(async () => {
		void done();
		void done();
	});
	await until(() => expect(draft()).toBeUndefined());
	await settle();
	const sent = api.requests.slice(before);
	expect(sent.filter((name) => name === "save")).toHaveLength(1);
	expect(sent.indexOf("save")).toBe(1);
	expect(mocks.toast.error).not.toHaveBeenCalled();
});

it("stays on the screen until Done has finished", async () => {
	await openReorder(20);
	await move(0, 1);
	expect(mocks.leaving.blocked).toBe(false);
	const finishCheck = api.hold("full");
	await pressDone();
	expect(mocks.leaving.blocked).toBe(true);
	await act(async () => mocks.leaving.attempt());
	expect(mocks.toast.show).toHaveBeenCalledOnce();
	finishCheck();
	await until(() => expect(draft()).toBeUndefined());
	expect(mocks.leaving.blocked).toBe(false);
});

it("saves nothing unchecked, and says so, when the screen closes during the check", async () => {
	await openReorder(20);
	await move(0, 1);
	// The other device's order must survive the read this cancels.
	api.ids = [...api.ids].reverse();
	const finishCheck = api.hold("full");
	await pressDone();
	const consoleError = vi.spyOn(console, "error").mockClear();
	act(() => view.unmount());
	finishCheck();
	await settle();
	expect(api.requests).not.toContain("save");
	expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining("wasn't saved"),
	);
	expect(consoleError).not.toHaveBeenCalled();
});

it("keeps the exact draft when the check fails", async () => {
	await openReorder(20);
	await move(0, 7);
	const pressed = draft();
	const reads = api.intercept;
	api.intercept = async () => json({ statusCode: 429 }, 429);
	await pressDone();
	await settle();
	expect(api.requests).not.toContain("save");
	expect(draft()).toEqual(pressed);
	api.intercept = reads;
	await pressDone();
	await until(() => expect(api.ids).toEqual(pressed));
});

it("does not save during a refresh or after a failed one", async () => {
	await openReorder(20);
	const reads = api.intercept;
	const finish = api.hold("full");
	const finishPage = api.hold("page 1");
	await refresh();
	await settle();
	await pressDone();
	expect(api.requests).not.toContain("save");
	expect(mocks.toast.error).toHaveBeenCalledOnce();
	finish();
	finishPage();
	await settle();

	api.intercept = async (name) =>
		name === "save" ? undefined : json({ statusCode: 429 }, 429);
	await refresh();
	await settle();
	await pressDone();
	await settle();
	expect(api.requests).not.toContain("save");

	// Once the List is known to be unchanged, the same draft saves.
	api.intercept = reads;
	await pressDone();
	await settle();
	expect(api.requests).toContain("save");
});

it("does not append a page to pages that are being refreshed", async () => {
	await open(50);
	const finish = api.hold("page 1");
	await remove(0);
	await until(() =>
		expect(api.requests.filter((r) => r === "page 1")).toHaveLength(2),
	);
	await reachEnd();
	await settle();
	finish();
	await settle();
	await until(() => expect(shown()).toEqual(api.ids));
});

it("waits for Retry after a failed page", async () => {
	await open(90);
	api.intercept = async () => json({ statusCode: 429 }, 429);
	await reachEnd();
	await until(() => expect(find("notice")).toHaveLength(1));
	const tried = api.requests.length;
	await reachEnd();
	await settle();
	expect(api.requests).toHaveLength(tried);

	api.intercept = async () => undefined;
	await act(async () => find("notice")[0].props.onRetry());
	await until(() => expect(shown()).toEqual(api.ids.slice(0, 60)));
	expect(find("notice")).toHaveLength(0);
});

it("keeps the page in place when a search is cleared", async () => {
	// FlashList's default follows the match to its place in the full List, which
	// pushed the search field off screen. Only a device shows the jump itself.
	await open(3);
	expect(grid().maintainVisibleContentPosition).toEqual({ disabled: true });
});

it("says No matches only after the whole List was searched", async () => {
	await open(300);
	const finish = api.hold("full");
	await search("Movie 299");
	expect(find("empty")).toHaveLength(0);
	expect(find("skeleton")).toHaveLength(1);
	finish();
	await until(() => expect(shown()).toEqual(["item-299"]));

	await search("nothing like this");
	expect(find("empty")[0].props.title).toBe("No matches");
	expect(find("skeleton")).toHaveLength(0);
	await search("");
	expect(shown()).toEqual(api.ids);
});

it("says so when Reorder cannot load the List, and tries again", async () => {
	await open(300);
	api.intercept = async () => json({ statusCode: 429 }, 429);
	await pressReorder();
	await until(() => expect(mocks.toast.error).toHaveBeenCalledOnce());
	expect(find("spinner")).toHaveLength(0);
	expect(draft()).toBeUndefined();

	api.intercept = async () => undefined;
	await pressReorder();
	await until(() => expect(draft()).toEqual(api.ids));
	expect(api.requests).toEqual(["page 1", "full", "full"]);
});

it("cancels Reorder when the sort changes while it loads", async () => {
	await open(300);
	const finish = api.hold("full");
	await pressReorder();
	await act(async () => find("sort-sheet")[0].props.onChange("title"));
	finish();
	await settle();
	expect(draft()).toBeUndefined();
});

it("shares a Public List by its owner's DID", async () => {
	await open(1);
	find("share-icon")[0].parent?.props.onPress();
	expect(mocks.share).toHaveBeenCalledExactlyOnceWith({
		path: "/profile/did:plc:alice/lists/mine",
		title: "Mine",
		surface: "list_detail",
	});
});

it("offers no Share on a Private List", async () => {
	await open(1, "at:space/did:plc:alice/xyz.opnshelf.lists/mine");
	expect(find("share-icon")).toHaveLength(0);
});
