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
	MediaQuickActionsSheet: () => null,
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
	useConfirmRemoveWatches: () => vi.fn(),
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
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const partial = {
	showId: "7",
	state: "partial",
	episodesWatched: 3,
	episodesTotal: 10,
	remainingEpisodes: 7,
	percentage: 30,
};

function pressToggle() {
	let view: ReactTestRenderer | undefined;
	act(() => {
		view = create(
			<MediaCard item={{ id: 7, type: "show", title: "Severance" }} actions />,
		);
	});
	if (!view) throw new Error("Card did not render");
	const toggle = view.root.find(
		(node) =>
			(node.type as unknown) === "Pressable" && !!node.props.accessibilityState,
	);
	const { accessibilityHint } = toggle.props;
	act(() => toggle.props.onPress({ stopPropagation: vi.fn() }));
	act(() => view?.unmount());
	return accessibilityHint;
}

describe("show card toggle when progress fails", () => {
	beforeEach(() => vi.clearAllMocks());

	it("keeps its action when only the refresh failed", () => {
		mocks.progress.mockReturnValue({
			data: { items: [partial] },
			isLoading: false,
			isError: true,
		});

		expect(pressToggle()).toBeUndefined();
		expect(mocks.push).not.toHaveBeenCalled();
		expect(mocks.showDialog).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Mark remaining episodes watched?" }),
		);
	});

	it("opens the show when progress never loaded", () => {
		mocks.progress.mockReturnValue({
			data: undefined,
			isLoading: false,
			isError: true,
		});

		expect(pressToggle()).toBe("Opens the show to manage your shelf");
		expect(mocks.push).toHaveBeenCalledTimes(1);
		expect(mocks.markShowWatched).not.toHaveBeenCalled();
	});
});
