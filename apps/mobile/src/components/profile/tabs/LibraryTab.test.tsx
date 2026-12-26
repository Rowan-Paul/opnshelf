import type { LibraryItemDto, ShowProgressDto } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateWatchActivityQueries } from "../../../../../../packages/api/src/watch-activity-queries";
import { LibraryTab } from "./LibraryTab";

const doubles = vi.hoisted(() => ({
	library: { current: [] as unknown[] },
	getProgress: vi.fn(),
	endReached: { current: undefined as (() => void) | undefined },
	cardRenders: { current: 0 },
}));

vi.mock("@opnshelf/api", async () => ({
	...(await vi.importActual<object>(
		"../../../../../../packages/api/src/library-view",
	)),
	showsControllerGetShowProgressOptions: (options: {
		query: { showIds: string[] };
	}) => ({
		queryKey: [{ _id: "showsControllerGetShowProgress", query: options.query }],
		queryFn: () => doubles.getProgress(options.query.showIds),
	}),
}));
vi.mock("@/lib/use-library", () => ({
	LIBRARY_FORMATS: [
		{ value: "bluray", label: "Blu-ray" },
		{ value: "dvd", label: "DVD" },
	],
	useUserLibrary: () => ({
		data: doubles.library.current,
		isLoading: false,
		isError: false,
	}),
}));
vi.mock("@/lib/use-end-reached", () => ({
	useEndReached: (callback: () => void) => {
		doubles.endReached.current = callback;
	},
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:viewer" } }),
}));
vi.mock("@/lib/use-media-card-columns", () => ({
	useMediaCardColumns: () => 3,
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));
vi.mock("react-native", () => ({ Pressable: "pressable", View: "view" }));
vi.mock("lucide-react-native", () => ({ ArrowUpDown: "icon", Disc: "icon" }));
vi.mock("@/components/lists/ListSortSheet", () => ({
	SortSheet: "sort-sheet",
}));
vi.mock("@/components/ui/button", () => ({ Button: "app-button" }));
vi.mock("@/components/ui/skeletons", () => ({
	PosterGridSkeleton: "skeleton",
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: "empty-state",
	ErrorState: "error-state",
}));
vi.mock("@/components/ui/text", () => ({ Text: "app-text" }));
vi.mock("@/components/ui/text-field", () => ({ TextField: "text-field" }));
// Reads progress the way the real read-only show card does.
vi.mock("@/components/media/MediaCard", async () => {
	const { createElement } = await import("react");
	const { findShowProgress, useShowProgressForShow } = await import(
		"@/lib/use-show-progress"
	);
	const Card = ({ item }: { item: { id: number; title: string } }) => {
		const query = useShowProgressForShow(item.id);
		doubles.cardRenders.current += 1;
		return createElement("card", {
			title: item.title,
			watched: findShowProgress(query.data, item.id)?.episodesWatched,
			isLoading: query.isLoading,
			isError: query.isError,
		});
	};
	return {
		MediaCard: ({ item }: { item: { type: string; title: string } }) =>
			item.type === "show"
				? createElement(Card as never, { item })
				: createElement("card", { title: item.title }),
	};
});

const libraryItem = (
	index: number,
	overrides: Partial<LibraryItemDto> = {},
): LibraryItemDto =>
	({
		id: `item-${index}`,
		mediaType: "show",
		mediaId: String(index),
		format: "bluray",
		media: { title: `Title ${String(index).padStart(4, "0")}` },
		...overrides,
	}) as LibraryItemDto;
const shows = (count: number) =>
	Array.from({ length: count }, (_, index) => libraryItem(index + 1));

let watched = 1;
const progressFor = (showIds: string[]) => ({
	items: showIds.map(
		(showId) => ({ showId, episodesWatched: watched }) as ShowProgressDto,
	),
});
const requestedIds = () =>
	doubles.getProgress.mock.calls.map(([ids]) => ids as string[]);

let client: QueryClient;
let renderer: ReactTestRenderer | undefined;
const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 5));
	});
const tab = () => (
	<QueryClientProvider client={client}>
		<LibraryTab userDid="did:plc:owner" />
	</QueryClientProvider>
);
async function open(items: LibraryItemDto[]) {
	doubles.library.current = items;
	act(() => {
		renderer = create(tab());
	});
	await settle();
}
const root = () => {
	if (!renderer) throw new Error("The Library is not open");
	return renderer.root;
};
const cards = () => root().findAllByType("card" as never);
const titles = () => cards().map((card) => card.props.title as string);
async function reachEnd() {
	act(() => doubles.endReached.current?.());
	await settle();
}
async function search(text: string) {
	act(() =>
		root()
			.findByType("text-field" as never)
			.props.onChangeText(text),
	);
	await settle();
}

describe("LibraryTab", () => {
	beforeEach(() => {
		watched = 1;
		doubles.cardRenders.current = 0;
		doubles.getProgress.mockReset();
		doubles.getProgress.mockImplementation(async (ids: string[]) =>
			progressFor(ids),
		);
		client = new QueryClient({
			defaultOptions: { queries: { retry: false, gcTime: Infinity } },
		});
	});
	afterEach(() => {
		act(() => renderer?.unmount());
		renderer = undefined;
		client.clear();
	});

	it("mounts 60 items and adds more each time the end is reached", async () => {
		const items = shows(130);
		await open(items);
		const all = items.map((item) => item.media.title);
		expect(titles()).toEqual(all.slice(0, 60));

		const rendersBefore = doubles.cardRenders.current;
		await reachEnd();
		expect(titles()).toEqual(all.slice(0, 120));
		// The first 60 cards are left alone: only the 60 new ones render, once
		// while loading and at most once more per arriving batch.
		expect(doubles.cardRenders.current - rendersBefore).toBeLessThanOrEqual(
			180,
		);

		await reachEnd();
		await reachEnd();
		expect(titles()).toEqual(all);
	});

	it("fetches progress in batches and never again for shows already loaded", async () => {
		await open(shows(130));
		expect(requestedIds().map((ids) => ids.length)).toEqual([50, 50]);
		expect(cards().every((card) => card.props.watched === 1)).toBe(true);

		await reachEnd();
		await reachEnd();
		expect(requestedIds().map((ids) => ids.length)).toEqual([50, 50, 30]);
		expect(new Set(requestedIds().flat()).size).toBe(130);
		expect(cards().every((card) => card.props.watched === 1)).toBe(true);
	});

	it("asks once for a show owned in several Formats, and never for a movie", async () => {
		await open([
			libraryItem(1),
			libraryItem(2, { mediaId: "1", format: "dvd" }),
			libraryItem(3, { mediaId: "1", mediaType: "season", seasonNumber: 2 }),
			libraryItem(4, { mediaType: "movie" }),
		]);
		expect(requestedIds()).toEqual([["1"]]);
		expect(cards().map((card) => card.props.watched)).toEqual([
			1,
			1,
			1,
			undefined,
		]);
	});

	it("searches, sorts and filters the whole Library, keeping loaded progress", async () => {
		const items = shows(130);
		items[129] = libraryItem(130, { format: "dvd" });
		await open(items);

		await search("Title 004");
		expect(titles()).toEqual(
			Array.from({ length: 10 }, (_, index) => `Title 004${index}`),
		);
		expect(doubles.getProgress).toHaveBeenCalledTimes(2);
		expect(cards().every((card) => card.props.watched === 1)).toBe(true);

		// Beyond the mounted window.
		await search("Title 0130");
		expect(titles()).toEqual(["Title 0130"]);
		await search("");
		expect(titles()).toHaveLength(60);

		act(() =>
			root()
				.findAllByType("pressable" as never)
				.find(
					(node) =>
						node.findAllByType("app-text" as never)[0]?.props.children ===
						"DVD",
				)
				?.props.onPress(),
		);
		expect(titles()).toEqual(["Title 0130"]);
	});

	it("starts over from the first items when the sort changes", async () => {
		await open(shows(130).reverse());
		await reachEnd();
		expect(titles()).toHaveLength(120);
		act(() =>
			root()
				.findByType("sort-sheet" as never)
				.props.onChange("title"),
		);
		expect(titles()).toHaveLength(60);
		expect(titles()[0]).toBe("Title 0001");
	});

	it("updates progress after an episode is marked, one request per batch", async () => {
		await open(shows(130));
		doubles.getProgress.mockClear();
		watched = 2;
		await act(async () => {
			await invalidateWatchActivityQueries(client);
		});
		await settle();
		expect(doubles.getProgress).toHaveBeenCalledTimes(2);
		expect(cards().every((card) => card.props.watched === 2)).toBe(true);
	});

	it("keeps the other cards' progress when one batch fails", async () => {
		doubles.getProgress.mockImplementation(async (ids: string[]) => {
			if (ids.includes("101")) throw { statusCode: 429 };
			return progressFor(ids);
		});
		await open(shows(130));
		await reachEnd();
		expect(cards().map((card) => card.props.watched)).toEqual([
			...Array(100).fill(1),
			...Array(20).fill(undefined),
		]);
		expect(cards().some((card) => card.props.isLoading)).toBe(false);
	});

	it("keeps loaded progress on screen when refreshing it while scrolling fails", async () => {
		await open(shows(130));
		// As after 30 seconds: the next cards of a loaded batch refresh it.
		await client.invalidateQueries({ refetchType: "none" });
		doubles.getProgress.mockClear();
		doubles.getProgress.mockRejectedValue(new TypeError("Network failed"));
		await reachEnd();

		expect(requestedIds().some((ids) => ids.includes("100"))).toBe(true);
		expect(cards().map((card) => card.props.watched)).toEqual([
			...Array(100).fill(1),
			...Array(20).fill(undefined),
		]);
	});

	it("stays usable offline and retries progress when the tab is opened again", async () => {
		doubles.getProgress.mockRejectedValue(new TypeError("Network failed"));
		await open(shows(130));
		await reachEnd();
		expect(titles()).toHaveLength(120);
		expect(cards().some((card) => card.props.isLoading)).toBe(false);

		doubles.getProgress.mockImplementation(async (ids: string[]) =>
			progressFor(ids),
		);
		act(() => renderer?.unmount());
		await open(shows(130));
		expect(titles()).toHaveLength(60);
		expect(cards().every((card) => card.props.watched === 1)).toBe(true);
	});

	it("reuses loaded progress when the tab is opened again", async () => {
		await open(shows(130));
		await reachEnd();
		act(() => renderer?.unmount());
		doubles.getProgress.mockClear();
		await open(shows(130));
		expect(titles()).toHaveLength(60);
		expect(doubles.getProgress).not.toHaveBeenCalled();
		expect(cards().every((card) => card.props.watched === 1)).toBe(true);
	});
});
