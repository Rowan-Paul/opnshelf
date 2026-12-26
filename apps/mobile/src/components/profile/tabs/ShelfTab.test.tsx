import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { step } from "@/test/async-races";
import { ShelfTab } from "./ShelfTab";

// Every loaded Watch stays on screen, so a render of the tab must not render the
// cards again, and a card must still follow its own data. The queries and Watch
// mutations are real; only the network and the native views are replaced.

const mocks = vi.hoisted(() => ({
	rendered: [] as string[],
	reachEnd: () => {},
}));

vi.mock("@/components/media/MediaCard", () => ({
	MediaCard: (props: { item: { title: string } }) => {
		mocks.rendered.push(props.item.title);
		const Card = "media-card" as never as React.FC<typeof props>;
		return <Card {...props} />;
	},
}));
vi.mock("react-native", () => ({
	Alert: { alert: vi.fn() },
	Pressable: "pressable",
	ScrollView: "scroll-view",
	View: "view",
}));
vi.mock("lucide-react-native", () => ({
	Check: "icon",
	ChevronDown: "icon",
	ChevronRight: "icon",
	Film: "icon",
	Layers: "icon",
	Search: "icon",
	SlidersHorizontal: "icon",
	Tv: "icon",
	X: "icon",
}));
vi.mock("expo-router", () => ({ Link: "link", router: { push: vi.fn() } }));
vi.mock("expo-secure-store", () => ({
	getItem: () => null,
	setItemAsync: () => Promise.resolve(),
}));
vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
	impactAsync: () => Promise.resolve(),
}));
vi.mock("../../../../modules/widget-bridge", () => ({
	requestWidgetUpdate: vi.fn(),
}));
vi.mock("@/lib/watch-completion", () => ({
	cachedCompletionProgress: vi.fn(),
	celebrateWatchCompletion: vi.fn(),
}));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:demo" } }),
}));
vi.mock("@/components/home/SectionHeader", () => ({ SectionHeader: "header" }));
vi.mock("@/components/tour/WelcomeTour", () => ({ TourAnchor: "anchor" }));
vi.mock("@/components/ui/bottom-sheet-modal", () => ({
	BottomSheetModal: "modal",
}));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: vi.fn() }),
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/components/ui/load-more", () => ({
	canLoadMore: ({ hasNextPage }: { hasNextPage: boolean }) => hasNextPage,
	LoadMoreFooter: () => null,
}));
vi.mock("@/components/ui/skeletons", () => ({
	PosterGridSkeleton: "skeleton",
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty",
	ErrorState: "error",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/components/ui/text-field", () => ({ TextField: "text-field" }));
vi.mock("@/lib/use-media-card-columns", () => ({
	useMediaCardColumns: () => 3,
}));
vi.mock("@/lib/use-end-reached", () => ({
	useEndReached: (callback: () => void) => {
		mocks.reachEnd = callback;
	},
}));

const movie = (n: number, changes = {}) => ({
	id: `movie:w${n}`,
	type: "movie",
	movieId: String(n),
	title: `Movie ${n}`,
	watchedDate: "2026-07-04T20:15:00.000Z",
	dayKey: "2026-07-04",
	watchCount: 1,
	createdAt: "2026-07-04T20:15:00.000Z",
	...changes,
});

let pages: ReturnType<typeof movie>[][];
let deletes: { url: string; finish: () => void }[];
let client: QueryClient;
let view: ReactTestRenderer;

const reply = (body: unknown) =>
	new Response(JSON.stringify(body), {
		headers: { "content-type": "application/json" },
	});

beforeEach(async () => {
	pages = [
		[movie(1), movie(2)],
		[movie(3), movie(4)],
	];
	deletes = [];
	vi.stubGlobal("fetch", async (request: Request) => {
		if (request.method === "DELETE")
			return new Promise<Response>((resolve) => {
				deletes.push({ url: request.url, finish: () => resolve(reply({})) });
			});
		const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
		return reply({
			items: pages[page - 1],
			page,
			hasNextPage: page < pages.length,
		});
	});
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	await step(() => {
		view = create(
			<QueryClientProvider client={client}>
				<ShelfTab userDid="did:plc:demo" isOwner />
			</QueryClientProvider>,
		);
	});
	await until(() => expect(cards()).toHaveLength(2));
	mocks.rendered.length = 0;
});
afterEach(() => {
	act(() => view.unmount());
	client.clear();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

/** Lets the queries and mutations run inside act until `check` passes. */
const until = (check: () => void) =>
	vi.waitFor(async () => {
		await step(() => new Promise((resolve) => setTimeout(resolve)));
		check();
	});
const cards = () =>
	view.root.findAllByType("media-card" as never).map((node) => node.props);
const card = (title: string) => {
	const found = cards().find((props) => props.item.title === title);
	if (!found) throw new Error(`${title} is not on the Shelf`);
	return found;
};
const type = (value: string) =>
	step(() =>
		view.root.findByType("text-field" as never).props.onChangeText(value),
	);
const refetch = () => step(() => client.invalidateQueries());

it("renders no card again while typing, and only the new cards of a page", async () => {
	await type("m");
	await type("mo");
	expect(mocks.rendered).toEqual([]);

	await step(() => mocks.reachEnd());
	await until(() => expect(cards()).toHaveLength(4));
	expect(new Set(mocks.rendered)).toEqual(new Set(["Movie 3", "Movie 4"]));
});

it("follows a Watch that is added, changed or removed, one card at a time", async () => {
	pages[0] = [movie(1, { watchCount: 2 }), movie(2)];
	await refetch();
	await until(() => expect(card("Movie 1").watchCount).toBe(2));
	expect(new Set(mocks.rendered)).toEqual(new Set(["Movie 1"]));

	pages[0] = [
		movie(5),
		movie(1, { watchedDate: undefined, dayKey: undefined }),
	];
	await refetch();
	await until(() =>
		expect(cards().map((props) => props.item.title)).toEqual([
			"Movie 5",
			"Movie 1",
		]),
	);
	expect(card("Movie 1").item.timestamp).toBeUndefined();
});

it("removes the Watch on the card after the Shelf moved, and spins that card only", async () => {
	pages[0] = [movie(5), movie(1), movie(2)];
	await refetch();
	await until(() => expect(cards()).toHaveLength(3));

	await step(() => card("Movie 2").onRemove());
	await until(() => expect(deletes).toHaveLength(1));
	expect(deletes[0]?.url).toMatch(/\/w2$/);
	expect(card("Movie 2").isRemoving).toBe(true);
	expect(card("Movie 1").isRemoving).toBe(false);

	pages[0] = [movie(5), movie(1)];
	await step(() => deletes[0]?.finish());
	await until(() => expect(cards()).toHaveLength(2));

	// Another Watch of the same movie takes this place on the Shelf.
	pages[0] = [movie(5), movie(1, { id: "movie:w9", watchCount: 3 })];
	await refetch();
	await until(() => expect(card("Movie 1").watchCount).toBe(3));
	await step(() => card("Movie 1").onRemove());
	await until(() => expect(deletes).toHaveLength(2));
	expect(deletes[1]?.url).toMatch(/\/w9$/);
});

it("rewrites every date when the device's timezone changes", async () => {
	const before = card("Movie 1").item.timestamp;
	vi.stubEnv("TZ", "Pacific/Kiritimati");
	await type("m");
	expect(card("Movie 1").item.timestamp).not.toBe(before);
	expect(card("Movie 1").item.timestamp).toContain("5");
});
