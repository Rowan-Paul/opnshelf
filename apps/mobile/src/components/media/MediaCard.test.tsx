import type { PropsWithChildren } from "react";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaCard } from "./MediaCard";

const mocks = vi.hoisted(() => ({
	progress: vi.fn(),
	push: vi.fn(),
	showDialog: vi.fn(),
	markShowWatched: vi.fn(),
	confirmRemove: vi.fn(),
}));
function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	ActivityIndicator: host("ActivityIndicator"),
	Pressable: host("Pressable"),
	View: host("View"),
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-linear-gradient", () => ({ LinearGradient: host("Gradient") }));
vi.mock("expo-router", () => ({
	Link: host("Link"),
	router: { push: mocks.push },
}));
vi.mock("lucide-react-native", () => ({
	Check: host("Check"),
	Plus: host("Plus"),
	Star: host("Star"),
	X: host("X"),
}));
vi.mock("@/components/detail/NoteEditorSheet", () => ({
	NoteEditorSheet: () => null,
}));
vi.mock("@/components/detail/RatingSheet", () => ({ RatingSheet: () => null }));
vi.mock("@/components/lists/AddToListSheet", () => ({
	AddToListSheet: () => null,
}));
vi.mock("@/components/media/MediaQuickActionsSheet", () => ({
	MediaQuickActionsSheet: host("QuickActions"),
}));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: () => null }));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: mocks.showDialog }),
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("@/lib/posthog", () => ({ posthog: { capture: vi.fn() } }));
vi.mock("@/lib/use-confirm-remove-watches", () => ({
	useConfirmRemoveWatches: () => mocks.confirmRemove,
}));
vi.mock("@/lib/use-lists", () => ({ useListMembership: () => ({}) }));
vi.mock("@/lib/use-note", () => ({ useNote: () => ({}) }));
vi.mock("@/lib/use-review", () => ({ useReview: () => ({}) }));
vi.mock("@/lib/use-show-progress", () => ({
	useShowProgressForShow: mocks.progress,
	findShowProgress: (
		data: { items: { showId: string }[] } | undefined,
		showId: string,
	) => data?.items.find((item) => item.showId === showId),
}));
vi.mock("@/lib/use-watch-actions", () => ({
	useWatchActions: () => ({ markShowWatched: mocks.markShowWatched }),
}));
vi.mock("@/lib/use-watch-status", () => ({ useWatchStatus: () => ({}) }));
vi.mock("@/lib/use-retry-show-progress", () => ({
	useRetryShowProgress: () => () => {},
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const progress = (state: string) => ({
	showId: "7",
	state,
	episodesWatched: 3,
	episodesTotal: 10,
	remainingEpisodes: 7,
	percentage: 30,
});

function renderCard(items?: unknown[]) {
	mocks.progress.mockReturnValue({
		data: items && { items },
		isLoading: false,
		isError: true,
	});
	let view: ReactTestRenderer | undefined;
	act(() => {
		view = create(
			<MediaCard item={{ id: 7, type: "show", title: "Severance" }} actions />,
		);
	});
	if (!view) throw new Error("Card did not render");
	const find = (type: string, prop: string) =>
		view?.root.find(
			(node) => (node.type as unknown) === type && prop in node.props,
		).props ?? {};
	return {
		toggle: find("Pressable", "accessibilityState"),
		sheet: find("QuickActions", "onToggleWatched"),
	};
}

const triggers = {
	"corner toggle": ({ toggle }: ReturnType<typeof renderCard>) =>
		toggle.onPress({ stopPropagation: vi.fn() }),
	"quick-action sheet": ({ sheet }: ReturnType<typeof renderCard>) =>
		sheet.onToggleWatched(),
};

describe.each(
	Object.entries(triggers),
)("show card %s when a progress request failed", (_name, press) => {
	beforeEach(() => vi.clearAllMocks());

	it.each([
		["partial", mocks.showDialog],
		["complete", mocks.confirmRemove],
		["unwatched", mocks.markShowWatched],
	])("keeps its action for loaded %s progress", (state, action) => {
		const card = renderCard([progress(state)]);
		act(() => press(card));

		expect(card.toggle.accessibilityHint).toBeUndefined();
		expect(action).toHaveBeenCalledTimes(1);
		expect(mocks.push).not.toHaveBeenCalled();
	});

	it.each([
		["never loaded", undefined],
		["misses this show", []],
		["is unavailable", [progress("unavailable")]],
	])("opens the show when progress %s", (_case, items) => {
		const card = renderCard(items);
		act(() => press(card));

		expect(card.toggle.accessibilityHint).toBe(
			"Opens the show to manage your shelf",
		);
		expect(mocks.push).toHaveBeenCalledTimes(1);
		expect(mocks.showDialog).not.toHaveBeenCalled();
		expect(mocks.confirmRemove).not.toHaveBeenCalled();
		expect(mocks.markShowWatched).not.toHaveBeenCalled();
	});
});
