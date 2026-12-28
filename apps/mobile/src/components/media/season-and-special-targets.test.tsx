import type { FollowedActivityItemDto, MediaInListDto } from "@opnshelf/api";
import { createElement, type PropsWithChildren, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ListItemCard } from "@/components/lists/ListItemCard";
import { ActivityCard } from "@/components/social/ActivityCard";
import { ActivityRow } from "@/components/social/ActivityRow";

// A Season in a List and a special in the feed act on themselves, never on the
// whole show. Runs the real cards, sheet and confirmation helper.

type Dialog = {
	title: string;
	description: string;
	actions: { label: string; onPress?: () => void }[];
};
const mocks = vi.hoisted(() => ({
	showDialog: vi.fn(),
	reads: vi.fn(() => ({})),
	seasons: [] as unknown[],
	markShowWatched: vi.fn(),
	unmarkShowWatched: vi.fn(),
	markSeasonWatched: vi.fn(),
	unmarkSeasonWatched: vi.fn(),
	markEpisodeWatched: vi.fn(),
	unmarkEpisodeWatched: vi.fn(),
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
			"Clock",
			"MoreHorizontal",
			"User",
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
vi.mock("@/lib/use-lists", () => ({ useListMembership: mocks.reads }));
vi.mock("@/lib/use-note", () => ({ useNote: mocks.reads }));
vi.mock("@/lib/use-review", () => ({ useReview: mocks.reads }));
vi.mock("@/lib/use-retry-show-progress", () => ({
	useRetryShowProgress: () => () => {},
}));
vi.mock("@/lib/use-show-progress", () => {
	const show = () => ({
		showId: "7",
		state: "partial",
		seasons: mocks.seasons,
	});
	return {
		useShowProgressForShow: () => ({ data: { items: [show()] } }),
		findShowProgress: show,
	};
});
vi.mock("@/lib/use-watch-actions", () => ({ useWatchActions: () => mocks }));
vi.mock("@/lib/use-watch-status", () => ({
	useWatchStatus: () => ({
		isTracking: true,
		showWatchHistory: [{}],
		isEpisodeWatched: () => false,
		episodeWatchCount: () => 0,
	}),
}));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@/components/detail/StarRating", () => ({ StarRating: () => null }));
vi.mock("@/components/reviews/SpoilerShield", () => ({
	SpoilerShield: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/lib/use-watching-check-in", () => ({
	confirmWatchingCheckIn: () => {},
	useWatchingCheckIn: () => ({}),
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const item = (seasonNumber: number) =>
	({
		id: `s${seasonNumber}`,
		mediaType: "season",
		mediaId: "7",
		seasonNumber,
		watchCount: 0,
		media: { title: "Severance" },
	}) as unknown as MediaInListDto;
const season = (state: string, episodesWatched: number) => ({
	seasonNumber: 2,
	state,
	episodesWatched,
	episodesTotal: 9,
	remainingEpisodes: 9 - episodesWatched,
});

let view: ReactTestRenderer;
const render = (ui: ReactNode) =>
	act(() => {
		view = create(ui as never);
	});
beforeEach(() => {
	vi.clearAllMocks();
	mocks.seasons = [];
});
afterEach(() => {
	act(() => view.unmount());
	expect(mocks.markShowWatched).not.toHaveBeenCalled();
	expect(mocks.unmarkShowWatched).not.toHaveBeenCalled();
});

const text = (node: unknown): string =>
	typeof node === "string"
		? node
		: ((node as { children?: unknown[] }).children ?? []).map(text).join("");
const all = (name: string) =>
	view.root.findAll((node) => (node.type as unknown) === name);
const button = (label: string) =>
	all("Pressable").find(
		(node) => (node.props.accessibilityLabel ?? text(node)) === label,
	);
const press = (label: string) =>
	act(() => {
		const target = button(label);
		if (!target) throw new Error(`No button "${label}"`);
		target.props.onPress({ stopPropagation: () => {} });
	});
const longPress = () =>
	act(() =>
		all("Pressable")
			.find((node) => node.props.onLongPress)
			?.props.onLongPress(),
	);
const answer = (label: string) => {
	const dialog = mocks.showDialog.mock.calls[0][0] as Dialog;
	act(() => dialog.actions.find((a) => a.label === label)?.onPress?.());
	return dialog.description;
};

it("removes only the Season of a List card, by name, after asking", () => {
	mocks.seasons = [season("complete", 9)];
	render(<ListItemCard item={item(2)} />);
	press("Remove from shelf");
	expect(mocks.unmarkSeasonWatched).not.toHaveBeenCalled();
	expect(answer("Remove all")).toBe(
		"This will remove all watches of Severance Season 2. This action cannot be undone.",
	);
	expect(mocks.unmarkSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
});

it("marks only what remains of that Season", () => {
	mocks.seasons = [season("partial", 3)];
	render(<ListItemCard item={item(2)} />);
	press("3 of 9 episodes watched. Mark remaining watched");
	expect(answer("Mark remaining")).toBe(
		"This will add Watches for the 6 remaining aired episodes of Severance Season 2.",
	);
	expect(mocks.markSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
});

it("marks an unwatched Season of a partly watched show", () => {
	mocks.seasons = [season("unwatched", 0)];
	render(<ListItemCard item={item(2)} />);
	press("Add to shelf");
	expect(mocks.markSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
});

it("offers no check mark when the Season's progress is unknown", () => {
	mocks.seasons = [season("complete", 9)];
	render(<ListItemCard item={item(0)} />);
	const labels = all("Pressable").map(
		(node) => node.props.accessibilityLabel ?? text(node),
	);
	expect(labels.filter((label) => /shelf|watched/i.test(label))).toEqual([]);
});

it("opens the quick actions of that Season, and closes them for the next", () => {
	mocks.seasons = [season("complete", 9)];
	render(<ListItemCard item={item(2)} />);
	longPress();
	expect(text(all("Sheet")[0])).toContain("Severance Season 2");
	const reads = mocks.reads.mock.lastCall as unknown as [object];
	expect(reads[0]).toMatchObject({ mediaId: "7", seasonNumber: 2 });
	for (const [target] of mocks.reads.mock.calls.slice(-3) as unknown as [
		object,
	][])
		expect(target).toMatchObject({ mediaId: "7", seasonNumber: 2 });

	act(() => view.update((<ListItemCard item={item(3)} />) as never));
	expect(all("Sheet")).toHaveLength(0);
});

it("treats a special in the feed as an episode", () => {
	const special = {
		id: "a",
		type: "episode",
		actor: { did: "alex", handle: "alex.test" },
		showId: "7",
		showTitle: "Severance",
		seasonNumber: 0,
		episodeNumber: 5,
		episodeName: "Behind the scenes",
		activityAt: "2026-12-21T21:40:00.000Z",
	} as FollowedActivityItemDto;
	render(<ActivityCard activity={special} />);
	expect(text(view.root)).toContain("S0E5 - Behind the scenes");
	press("Add to shelf");
	expect(mocks.markEpisodeWatched).toHaveBeenCalledExactlyOnceWith(0, 5);
	act(() => view.unmount());

	render(<ActivityRow activity={special} now={0} />);
	expect(text(view.root)).toContain("S0E5 - Behind the scenes");
});

it("shows a Watch merged with its Review as one card that keeps its actions", () => {
	const watch = {
		id: "a",
		type: "episode",
		actor: { did: "alex", handle: "alex.test" },
		showId: "7",
		showTitle: "Severance",
		seasonNumber: 1,
		episodeNumber: 5,
		episodeName: "The Grim Barbarity",
		episodeOverview: "The synopsis",
		activityAt: "2026-12-21T21:40:00.000Z",
	} as FollowedActivityItemDto;
	const review = {
		...watch,
		id: "b",
		type: "review",
		reviewContent: "Still holds up",
	} as FollowedActivityItemDto;
	render(<ActivityCard activity={watch} review={review} />);
	expect(text(view.root)).toContain("watched and reviewed an episode of");
	expect(text(view.root)).toContain("Still holds up");
	expect(text(view.root)).not.toContain("The synopsis");
	press("Add to shelf");
	expect(mocks.markEpisodeWatched).toHaveBeenCalledExactlyOnceWith(1, 5);
	act(() => view.unmount());

	render(<ActivityRow activity={watch} review={review} now={0} />);
	expect(text(view.root)).toContain("watched and reviewed an episode of");
});

// An older API, or a cached answer, leaves out the 0 of a special.
it.each([
	["episode", { episodeNumber: 1 }],
	["episode", { seasonNumber: 2 }],
	["season", {}],
])("offers no actions on an incomplete %s item %o", (mediaType, coords) => {
	mocks.seasons = [season("complete", 9)];
	const incomplete = { ...item(0), seasonNumber: undefined, ...coords };
	render(
		<ListItemCard item={{ ...incomplete, mediaType } as MediaInListDto} />,
	);
	const [link, ...buttons] = all("Pressable");
	expect(link.props.onLongPress).toBeUndefined();
	expect(buttons).toEqual([]);
});

it("offers no actions on an incomplete episode in the feed", () => {
	const activity = {
		id: "a",
		type: "episode",
		actor: { did: "alex", handle: "alex.test" },
		showId: "7",
		showTitle: "Severance",
		episodeNumber: 5,
		activityAt: "2026-12-21T21:40:00.000Z",
	} as FollowedActivityItemDto;
	render(<ActivityCard activity={activity} />);
	expect(button("Add to shelf")).toBeUndefined();
	expect(button("On shelf")).toBeUndefined();
});
