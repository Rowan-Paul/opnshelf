import { createElement, type PropsWithChildren, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MediaTrackingActions } from "@/components/detail/MediaTrackingActions";
import { SeasonCard } from "@/components/detail/SeasonCard";
import { MediaCard } from "@/components/media/MediaCard";
import { MediaActionBar } from "@/components/social/MediaActionBar";

// Every control that removes a whole show or season, with the real
// confirmation helper and quick-actions sheet: only the dialog host is faked.

type Dialog = {
	title: string;
	description: string;
	actions: { label: string; onPress?: () => void }[];
};
const mocks = vi.hoisted(() => ({
	events: [] as string[],
	showDialog: vi.fn(),
	unmarkShow: vi.fn(),
	unmarkSeason: vi.fn(),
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
vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: {},
	impactAsync: async () => {},
}));
vi.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }));
vi.mock("expo-router", () => ({ Link: host("Link"), router: {} }));
vi.mock("lucide-react-native", () => {
	const icon = () => null;
	return Object.fromEntries(
		[
			"CalendarClock",
			"CalendarOff",
			"Check",
			"ChevronDown",
			"ChevronRight",
			"ListPlus",
			"MoreHorizontal",
			"Play",
			"Plus",
			"Star",
			"StickyNote",
			"X",
		].map((name) => [name, icon]),
	);
});
vi.mock("@tanstack/react-query", async (original) => ({
	...(await original<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({}),
}));
vi.mock("@/components/detail/NoteEditorSheet", () => ({
	NoteEditorSheet: () => null,
}));
vi.mock("@/components/detail/RatingSheet", () => ({ RatingSheet: () => null }));
vi.mock("@/components/detail/WatchDatePickerModal", () => ({
	WatchDatePickerModal: () => null,
}));
vi.mock("@/components/detail/WatchHistorySheet", () => ({
	WatchHistorySheet: () => null,
}));
vi.mock("@/components/lists/AddToListSheet", () => ({
	AddToListSheet: () => null,
}));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: () => null }));
vi.mock("@/components/ui/bottom-sheet-modal", async () => {
	const { useEffect, useRef } = await import("react");
	return {
		BottomSheetModal: ({
			visible,
			onClosed,
			children,
		}: PropsWithChildren<{ visible: boolean; onClosed?: () => void }>) => {
			const wasOpen = useRef(false);
			useEffect(() => {
				if (!visible && wasOpen.current) {
					mocks.events.push("sheet closed");
					onClosed?.();
				}
				wasOpen.current = visible;
			});
			return visible ? createElement("Sheet", null, children) : null;
		},
	};
});
vi.mock("@/components/ui/button", () => ({
	Button: ({ label, ...props }: { label: string }) =>
		createElement("Pressable", props, label),
}));
vi.mock("@/components/ui/dialog", () => ({
	useDialog: () => ({ showDialog: mocks.showDialog }),
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("@/lib/detail-layout-lock", () => ({ useDetailLayoutLock: () => {} }));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/use-lists", () => ({ useListMembership: () => ({}) }));
vi.mock("@/lib/use-note", () => ({ useNote: () => ({}) }));
vi.mock("@/lib/use-review", () => ({ useReview: () => ({}) }));
vi.mock("@/lib/use-retry-show-progress", () => ({
	useRetryShowProgress: () => () => {},
}));
vi.mock("@/lib/use-show-progress", () => {
	const progress = {
		showId: "7",
		state: "complete",
		episodesWatched: 9,
		episodesTotal: 9,
	};
	return {
		useShowProgressForShow: () => ({ data: { items: [progress] } }),
		findShowProgress: () => progress,
	};
});
vi.mock("@/lib/use-watch-actions", () => ({
	useWatchActions: () => ({
		unmarkShowWatched: mocks.unmarkShow,
		unmarkSeasonWatched: mocks.unmarkSeason,
	}),
}));
vi.mock("@/lib/use-watch-status", () => ({
	useWatchStatus: () => ({ isTracking: true, showWatchHistory: [{}] }),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	confirmWatchingCheckIn: () => {},
	useWatchingCheckIn: () => ({}),
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const progress = {
	state: "complete",
	episodesWatched: 9,
	episodesTotal: 9,
} as const;
const card = (
	<MediaCard item={{ id: 7, type: "show", title: "Severance" }} actions />
);

let view: ReactTestRenderer | undefined;
beforeEach(() => {
	vi.clearAllMocks();
	mocks.events.length = 0;
	mocks.showDialog.mockImplementation(() => mocks.events.push("dialog"));
});
afterEach(() => act(() => view?.unmount()));

const text = (node: unknown): string =>
	typeof node === "string"
		? node
		: ((node as { children?: unknown[] }).children ?? []).map(text).join("");
const press = (label: string, prop = "onPress") =>
	act(() => {
		const target = view?.root
			.findAll(
				(node) => (node.type as unknown) === "Pressable" && node.props[prop],
			)
			.find(
				(node) =>
					prop !== "onPress" ||
					(node.props.accessibilityLabel ?? text(node)) === label,
			);
		if (!target) throw new Error(`No button "${label}"`);
		target.props[prop]({ stopPropagation: () => {} });
	});

it.each<[string, ReactNode, () => void, string, () => unknown]>([
	[
		"card corner button",
		card,
		() => press("Remove from shelf"),
		"Severance",
		() => mocks.unmarkShow,
	],
	[
		"card quick-actions sheet",
		card,
		() => {
			press("", "onLongPress");
			const sheet = view?.root.findAll(
				(node) => (node.type as unknown) === "Sheet",
			)[0];
			act(() =>
				sheet
					?.findAll((node) => (node.type as unknown) === "Pressable")
					.find((node) => text(node) === "Remove from shelf")
					?.props.onPress(),
			);
			// iOS dismisses a dialog opened on top of a closing sheet.
			expect(mocks.events).toEqual(["sheet closed", "dialog"]);
		},
		"Severance",
		() => mocks.unmarkShow,
	],
	[
		"feed bar",
		<MediaActionBar key="bar" type="show" id="7" title="Severance" />,
		() => press("On shelf"),
		"Severance",
		() => mocks.unmarkShow,
	],
	[
		"Show page",
		<MediaTrackingActions
			key="show"
			mediaType="show"
			showId="7"
			title="Severance"
			progress={progress}
			renderTrailing={() => null}
		/>,
		() => press("Remove from shelf"),
		"Severance",
		() => mocks.unmarkShow,
	],
	[
		"Season page",
		<MediaTrackingActions
			key="season"
			mediaType="season"
			showId="7"
			seasonNumber={2}
			episodeCount={9}
			progress={progress}
			renderTrailing={() => null}
		/>,
		() => press("Remove from shelf"),
		"Season 2",
		() => mocks.unmarkSeason,
	],
	[
		"Season row",
		<SeasonCard
			key="row"
			actions
			season={{
				showId: 7,
				showSlug: "severance",
				seasonNumber: 2,
				name: "Season 2",
				progress,
			}}
		/>,
		() => press(""),
		"Season 2",
		() => mocks.unmarkSeason,
	],
])("%s asks before removing every Watch", (_name, ui, remove, title, unmark) => {
	act(() => {
		view = create(ui as never);
	});
	remove();

	expect(unmark()).not.toHaveBeenCalled();
	expect(mocks.showDialog).toHaveBeenCalledTimes(1);
	const dialog = mocks.showDialog.mock.calls[0][0] as Dialog;
	expect(dialog.title).toBe("Remove all watches?");
	expect(dialog.description).toBe(
		`This will remove all watches of ${title}. This action cannot be undone.`,
	);

	act(() =>
		dialog.actions.find(({ label }) => label === "Remove all")?.onPress?.(),
	);
	expect(unmark()).toHaveBeenCalledTimes(1);
});
