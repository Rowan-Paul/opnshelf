import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LetterboxdTransfer } from "./LetterboxdTransfer";

const counts = {
	pending: 0,
	transferred: 0,
	existing: 0,
	conflict: 0,
	unresolved: 0,
	failed: 0,
	excluded: 0,
};
const ready = {
	status: "ready",
	matched: 10,
	titles: 10,
	unresolvedTitles: 1,
	deleted: 2,
	files: [
		{
			name: "likes/films.csv",
			rows: 1,
			supported: false,
			note: "Likes have no Opnshelf equivalent.",
		},
	],
	records: [
		{ ...counts, type: "watches", pending: 8, existing: 1 },
		{ ...counts, type: "ratings", pending: 1 },
		{ ...counts, type: "reviews", pending: 1 },
		{ ...counts, type: "watchlist", unresolved: 1 },
		{ ...counts, type: "lists" },
	],
};
const mocks = vi.hoisted(() => ({
	transfer: {} as Record<string, unknown>,
	mutate: vi.fn(),
	statusKeys: [] as unknown[][],
}));

vi.mock("@opnshelf/api", async (original) => ({
	...(await original<typeof import("@opnshelf/api")>()),
}));
vi.mock("@tanstack/react-query", () => ({
	keepPreviousData: (data: unknown) => data,
	useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
		if (queryKey.includes("status")) mocks.statusKeys.push(queryKey);
		return { data: mocks.transfer, isPending: false, refetch: vi.fn() };
	},
	useInfiniteQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
		data: {
			pages: [
				queryKey.includes("unresolved")
					? {
							total: 1,
							items: [{ id: "title-1", name: "The Odyssey", year: 2026 }],
						}
					: { total: 0, items: [] },
			],
		},
		isPending: false,
		hasNextPage: false,
		isFetchingNextPage: false,
		isFetchNextPageError: false,
		fetchNextPage: vi.fn(),
	}),
	useMutation: ({ mutationKey }: { mutationKey: string[] }) => ({
		mutate: (variables: unknown) => mocks.mutate(mutationKey.at(-1), variables),
		isPending: false,
	}),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("react-native", () => ({
	View: "view",
	Pressable: "pressable",
	ScrollView: "scrollview",
	Switch: "switch",
}));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("expo-router", () => ({ router: { dismissTo: vi.fn() } }));
vi.mock("expo-file-system", () => ({ File: { pickFileAsync: vi.fn() } }));
vi.mock("@/lib/env", () => ({ env: { apiUrl: "http://api.test" } }));
vi.mock("@/lib/use-end-reached", () => ({ useEndReached: vi.fn() }));
vi.mock("@/components/ui/bottom-sheet-modal", () => ({
	BottomSheetModal: "sheet",
}));
vi.mock("@/components/ui/text-field", () => ({ TextField: "field" }));
vi.mock("@/components/ui/load-more", () => ({
	canLoadMore: () => false,
	LoadMoreFooter: () => null,
}));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: "poster" }));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));

let renderer: ReactTestRenderer;
beforeEach(() => {
	mocks.transfer = ready;
	mocks.statusKeys = [];
});
afterEach(() => {
	act(() => renderer.unmount());
	vi.clearAllMocks();
});
function mount() {
	act(() => {
		renderer = create(<LetterboxdTransfer />);
	});
}
const text = () =>
	renderer.root
		.findAllByType("text" as never)
		.map((node) => [node.props.children].flat().join(""));
const button = (label: string) =>
	renderer.root.find(
		(node) => (node.type as unknown) === "button" && node.props.label === label,
	);

it("explains the export steps before anything is uploaded", () => {
	mocks.transfer = { ...ready, status: "none" };
	mount();
	expect(button("Choose export ZIP")).toBeTruthy();
	expect(text().join("\n")).toContain("Nothing is written before that");
});

it("previews each record type and the films that need a match", () => {
	mount();
	const lines = text();
	expect(lines).toContain("8 to transfer · 1 already on Opnshelf");
	expect(lines).toContain("0 to transfer · 1 without a match");
	expect(lines).toContain("None in this export");
	expect(lines).toContain("The Odyssey (2026)");
	expect(button("Choose film")).toBeTruthy();
});

it("writes only after confirmation, with the choices made", () => {
	mount();
	const toggle = (label: string) =>
		renderer.root.find(
			(node) =>
				(node.type as unknown) === "switch" &&
				node.props.accessibilityLabel === label,
		);
	act(() => toggle("Transfer Reviews").props.onValueChange(false));
	act(() => toggle("Include 2 deleted entries").props.onValueChange(true));
	expect(mocks.statusKeys.at(-1)?.at(-1)).toBe(true);
	expect(mocks.mutate).not.toHaveBeenCalled();
	// The counts on screen are still of the earlier choice: no confirming yet.
	expect(button("Transfer 9 records").props.disabled).toBe(true);
	mocks.transfer = { ...ready, options: { includeDeleted: true } };
	act(() => toggle("Transfer Ratings").props.onValueChange(true));
	expect(button("Transfer 9 records").props.disabled).toBe(false);
	act(() => button("Transfer 9 records").props.onPress());
	expect(mocks.mutate).toHaveBeenCalledWith("confirm", undefined);
});

it("shows progress and why a transfer is waiting", () => {
	mocks.transfer = {
		...ready,
		status: "transferring",
		waiting: "Your repository limits how many records can be written.",
		records: [{ ...counts, type: "watches", transferred: 3, pending: 6 }],
	};
	mount();
	const lines = text().join("\n");
	expect(lines).toContain("3 of 9 records processed");
	expect(lines).toContain("Your repository limits");
});

it("offers a retry and the films still to match after it finishes", () => {
	mocks.transfer = {
		...ready,
		status: "completed",
		completedAt: "2026-11-27T13:54:00.000Z",
		options: {
			watches: true,
			ratings: true,
			reviews: true,
			watchlist: true,
			lists: true,
			includeDeleted: false,
			reviewSpoilers: false,
		},
		records: [
			{ ...counts, type: "watches", transferred: 8, existing: 1 },
			{ ...counts, type: "watchlist", unresolved: 1 },
		],
	};
	mount();
	expect(text()).toContain("8 transferred · 1 already on Opnshelf");
	act(() => button("Transfer matched films").props.onPress());
	expect(mocks.mutate).toHaveBeenCalledWith("retry", undefined);
});
