import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PublicListScreen } from "./PublicListScreen";

const mocks = vi.hoisted(() => ({ share: vi.fn(), uri: "" }));

vi.mock("expo-router", () => ({
	Stack: {
		Screen: ({ options }: { options: { headerRight?: () => ReactNode } }) =>
			options.headerRight?.() ?? null,
	},
	useLocalSearchParams: () => ({ handle: "alice.test", slug: "old-name" }),
}));
vi.mock("react-native", () => ({
	Pressable: "pressable",
	RefreshControl: "refresh",
	View: "view",
}));
vi.mock("lucide-react-native", () => ({ List: "icon", Share2: "share-icon" }));
vi.mock("@shopify/flash-list", () => ({ FlashList: "flash-list" }));
vi.mock("@/components/lists/ListInfoCard", () => ({ ListInfoCard: "card" }));
vi.mock("@/components/lists/ListItemCard", () => ({ ListItemCard: "item" }));
vi.mock("@/components/lists/ListItemsToolbar", () => ({
	LIST_EMPTY_TITLE: "",
	LIST_NO_MATCHES_MESSAGE: "",
	LIST_NO_MATCHES_TITLE: "",
	ListItemsToolbar: "toolbar",
	useListItemsFilter: () => ({ filteredItems: [] }),
	useListSearch: () => ({ search: "", query: "" }),
}));
vi.mock("@/components/lists/ListSortSheet", () => ({
	ListSortSheet: "sort-sheet",
}));
vi.mock("@/components/ui/skeletons", () => ({
	PosterGridSkeleton: "skeleton",
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty",
	ErrorState: "error",
	StaleDataNotice: "notice",
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/share-link", () => ({ shareLink: mocks.share }));
vi.mock("@/lib/use-media-card-columns", () => ({
	useMediaCardColumns: () => 3,
}));
vi.mock("@/lib/use-public-profile", () => ({
	usePublicProfile: () => ({
		data: { did: "did:plc:alice", handle: "alice.test" },
	}),
	useProfileList: () => ({
		list: { name: "Mine", slug: "mine", uri: mocks.uri, total: 0 },
		items: [],
	}),
}));
vi.mock("@/lib/use-refresh", () => ({ useRefreshActiveQueries: () => ({}) }));
vi.mock("@/lib/use-show-progress", () => ({
	ShowProgressScope: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

let view: ReactTestRenderer;
const open = (uri: string) => {
	mocks.uri = uri;
	act(() => {
		view = create(<PublicListScreen />);
	});
	return view.root.findAllByType("share-icon" as never);
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => act(() => view.unmount()));

it("lets a visitor share a Public List by its owner's DID", () => {
	const [icon] = open("at://did:plc:alice/xyz.opnshelf.list/mine");
	icon.parent?.props.onPress();
	expect(mocks.share).toHaveBeenCalledExactlyOnceWith({
		path: "/profile/did:plc:alice/lists/mine",
		title: "Mine",
		surface: "list_detail",
	});
});

it("offers no Share on a Private List", () => {
	expect(open("at:space/did:plc:alice/xyz.opnshelf.lists/mine")).toEqual([]);
});
