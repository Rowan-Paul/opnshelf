import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnListScreen } from "./OwnListScreen";

// Search and Reorder need the whole List. These pin what the screen shows
// while it loads and when loading fails.

const mocks = vi.hoisted(() => ({
	list: {} as Record<string, unknown>,
	loadAll: [] as boolean[],
	toast: { error: vi.fn(), show: vi.fn() },
	refetch: vi.fn(),
}));

vi.mock("@/lib/use-lists", () => {
	const mutation = () => ({ mutate: vi.fn(), isPending: false });
	return {
		useList: (_slug: string, _sort: string, loadAll: boolean) => {
			mocks.loadAll.push(loadAll);
			return mocks.list;
		},
		useDeleteList: mutation,
		useRemoveListItem: mutation,
		useReorderListItems: mutation,
		useUpdateList: mutation,
		useUpdateListItemNote: mutation,
	};
});
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({}),
}));
vi.mock("expo-router", () => ({
	Stack: { Screen: () => null },
	useFocusEffect: () => {},
	useLocalSearchParams: () => ({ slug: "mine" }),
	useRouter: () => ({}),
}));
vi.mock("react-native", () => ({
	ActivityIndicator: "spinner",
	Pressable: "pressable",
	RefreshControl: "refresh",
	ScrollView: "scroll",
	Share: {},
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
	Share2: "icon",
	Trash2: "icon",
	X: "icon",
}));
vi.mock("@shopify/flash-list", () => ({
	FlashList: (props: Record<string, ReactNode>) => (
		<>
			{props.ListHeaderComponent}
			{(props.data as unknown as unknown[]).length === 0
				? props.ListEmptyComponent
				: null}
			{props.ListFooterComponent}
		</>
	),
}));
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
	ListItemCard: () => null,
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
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/use-debounce", () => ({ useDebounce: (v: string) => v }));
vi.mock("@/lib/use-media-card-columns", () => ({
	useMediaCardColumns: () => 3,
}));
vi.mock("@/lib/use-refresh", () => ({ useRefreshActiveQueries: () => ({}) }));
vi.mock("@/lib/use-show-progress", () => ({
	ShowProgressScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/lib/web-url", () => ({ webListUrl: () => "" }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const items = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		id: `item-${i}`,
		mediaId: `${i}`,
		mediaType: "movie",
		media: { title: `Movie ${i}` },
	}));

let view: ReactTestRenderer;
const find = (type: string) => view.root.findAllByType(type as never);
const update = (next: Record<string, unknown>) => {
	mocks.list = { ...mocks.list, ...next };
	return act(async () => view.update(<OwnListScreen />));
};
const type = (text: string) =>
	act(async () => find("field")[0].props.onChangeText(text));
const pressReorder = () =>
	act(async () => find("reorder-icon")[0].parent?.props.onPress());

beforeEach(async () => {
	vi.clearAllMocks();
	mocks.loadAll = [];
	mocks.list = {
		list: { name: "Mine", total: 300 },
		items: items(30),
		allLoaded: false,
		isLoadingAll: false,
		isFetching: false,
		isError: false,
		refetch: mocks.refetch,
	};
	await act(async () => {
		view = create(<OwnListScreen />);
	});
});
afterEach(() => act(() => view.unmount()));

it("says No matches only after the whole List was searched", async () => {
	expect(mocks.loadAll.at(-1)).toBe(false);
	await type("Movie 299");
	expect(mocks.loadAll.at(-1)).toBe(true);
	await update({ isLoadingAll: true });
	expect(find("empty")).toHaveLength(0);
	expect(find("skeleton")).toHaveLength(1);

	await type("nothing like this");
	await update({ items: items(300), allLoaded: true, isLoadingAll: false });
	expect(find("empty")[0].props.title).toBe("No matches");
	expect(find("skeleton")).toHaveLength(0);

	await type("");
	expect(mocks.loadAll.at(-1)).toBe(false);
});

it("starts Reorder with every item, after a running refetch", async () => {
	await pressReorder();
	expect(mocks.loadAll.at(-1)).toBe(true);
	expect(find("reorder-grid")).toHaveLength(0);

	await update({ items: items(300), allLoaded: true, isFetching: true });
	expect(find("reorder-grid")).toHaveLength(0);
	await update({ items: items(299), isFetching: false });
	expect(find("reorder-grid")[0].props.items).toHaveLength(299);
});

it("gives up on Reorder when the List cannot load, and tries again", async () => {
	await pressReorder();
	await update({ isError: true });
	expect(mocks.toast.error).toHaveBeenCalledOnce();
	expect(mocks.loadAll.at(-1)).toBe(false);
	expect(find("spinner")).toHaveLength(0);

	await update({ isFetching: true });
	await pressReorder();
	expect(mocks.refetch).toHaveBeenCalledOnce();
	await update({
		items: items(300),
		allLoaded: true,
		isError: false,
		isFetching: false,
	});
	expect(find("reorder-grid")[0].props.items).toHaveLength(300);
});

it("does not start Reorder from a List whose refresh failed", async () => {
	await update({ items: items(300), allLoaded: true, isError: true });
	await pressReorder();
	expect(find("reorder-grid")).toHaveLength(0);
	expect(mocks.refetch).toHaveBeenCalledOnce();
	expect(mocks.toast.error).toHaveBeenCalledOnce();
});

it("cancels Reorder when the sort changes while it loads", async () => {
	await pressReorder();
	await act(async () => find("sort-sheet")[0].props.onChange("title"));
	expect(mocks.loadAll.at(-1)).toBe(false);
	await update({ items: items(300), allLoaded: true });
	expect(find("reorder-grid")).toHaveLength(0);
});
