import { client, ratingsControllerGetRatingQueryKey } from "@opnshelf/api";
import {
	onlineManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { createElement, type PropsWithChildren, type ReactNode } from "react";
import {
	act,
	create,
	type ReactTestInstance,
	type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoreActionsButton } from "@/components/detail/MoreActionsButton";
import { RateReviewButton } from "@/components/detail/RateReviewButton";
import { WatchlistButton } from "@/components/detail/WatchlistButton";
import { MediaCard } from "@/components/media/MediaCard";
import { NotesTab } from "@/components/profile/tabs/NotesTab";
import { MediaActionBar } from "@/components/social/MediaActionBar";
import { useNote } from "@/lib/use-note";
import { useOwnedState } from "@/lib/use-owned-state";
import { useReview } from "@/lib/use-review";
import { ShowProgressScope } from "@/lib/use-show-progress";

// The sheets behind a poster, a feed card and a detail screen all edit a value
// that is still being read when they open. These run the real sheets and hooks
// against a network the test answers, and pin that nothing can be replaced
// before the User has seen it.

const marks = vi.hoisted(() => ({
	markShowWatched: vi.fn(),
	markSeasonWatched: vi.fn(),
}));
const sharing = vi.hoisted(() => ({
	platform: { OS: "ios" },
	share: vi.fn(),
	capture: vi.fn(),
	captureException: vi.fn(),
	errorToast: vi.fn(),
	deferClose: false,
	finishClose: undefined as (() => void) | undefined,
}));
const auth = vi.hoisted(() => ({
	user: { did: "did:plc:one" } as { did: string } | null,
}));

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	ActivityIndicator: host("ActivityIndicator"),
	Linking: {},
	Pressable: host("Pressable"),
	ScrollView: host("ScrollView"),
	Platform: sharing.platform,
	Share: {
		share: sharing.share,
		sharedAction: "shared",
		dismissedAction: "dismissed",
	},
	View: host("View"),
}));
vi.mock("react-native-keyboard-controller", () => ({
	KeyboardAvoidingView: host("View"),
}));
vi.mock("react-native-svg", () => ({ default: host("Svg"), Path: () => null }));
vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: {},
	NotificationFeedbackType: {},
	impactAsync: async () => {},
	notificationAsync: async () => {},
}));
vi.mock("expo-linear-gradient", () => ({ LinearGradient: host("Gradient") }));
vi.mock("expo-router", () => ({ Link: host("Link"), router: {} }));
vi.mock("lucide-react-native", () => {
	const icon = () => null;
	return Object.fromEntries(
		[
			"Bookmark",
			"Calendar",
			"Check",
			"ChevronRight",
			"Disc",
			"Heart",
			"ListPlus",
			"MessageSquare",
			"MoreHorizontal",
			"Pencil",
			"Play",
			"Plus",
			"Share2",
			"Star",
			"StarOff",
			"StickyNote",
			"Trash2",
			"X",
		].map((name) => [name, icon]),
	);
});
vi.mock("@/components/ui/bottom-sheet-modal", async () => {
	const { useEffect, useRef } = await import("react");
	return {
		BottomSheetModal: ({
			visible,
			onClosed,
			children,
		}: PropsWithChildren<{ visible: boolean; onClosed?: () => void }>) => {
			const wasOpen = useRef(false);
			const closed = useRef(onClosed);
			closed.current = onClosed;
			useEffect(() => {
				if (!visible && wasOpen.current) {
					if (sharing.deferClose)
						sharing.finishClose = () => closed.current?.();
					else closed.current?.();
				}
				wasOpen.current = visible;
			});
			return visible ? createElement("Sheet", null, children) : null;
		},
	};
});
vi.mock("@/components/ui/keyboard-sheet-modal", () => ({
	KeyboardSheetModal: ({
		visible,
		onRequestClose,
		children,
	}: PropsWithChildren<{ visible: boolean; onRequestClose: () => void }>) =>
		visible
			? createElement(
					"Sheet",
					null,
					createElement("Editor-close", { onPress: onRequestClose }),
					children,
				)
			: null,
}));
vi.mock("@/components/ui/button", () => ({
	Button: ({ label, ...props }: { label: string }) =>
		createElement("Pressable", props, label),
}));
vi.mock("@/components/ui/text-field", () => ({ TextField: host("Input") }));
vi.mock("@/components/ui/skeletons", () => ({
	ListRowsSkeleton: host("Skeleton"),
	ReviewsSkeleton: host("Skeleton"),
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: () => null,
	ErrorState: () => null,
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({
		success: () => {},
		error: sharing.errorToast,
		show: () => {},
	}),
}));
vi.mock("@/components/ui/dialog", () => ({ useDialog: () => ({}) }));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: () => null }));
vi.mock("@/components/detail/ReviewEditorSheet", () => ({
	ReviewEditorSheet: host("ReviewEditor"),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ user: auth.user, isAuthenticated: !!auth.user }),
}));
vi.mock("@/lib/detail-layout-lock", () => ({ useDetailLayoutLock: () => {} }));
vi.mock("@/lib/posthog", () => ({
	posthog: {
		capture: sharing.capture,
		captureException: sharing.captureException,
	},
}));
vi.mock("@/lib/use-confirm-remove-watches", () => ({
	useConfirmRemoveWatches: () => () => {},
}));
vi.mock("@/lib/use-tw-style", () => ({ useTwStyle: () => ({}) }));
vi.mock("@/lib/use-watch-actions", () => ({ useWatchActions: () => marks }));
vi.mock("@/lib/use-watch-status", () => ({
	useWatchStatus: () => ({ episodeWatchCount: () => 0 }),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	confirmWatchingCheckIn: () => {},
	useWatchingCheckIn: () => ({}),
}));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

type Read = {
	path: string;
	mediaId: string | null;
	method: string;
	body: unknown;
	answer: (value: unknown) => void;
	fail: () => void;
	/** No connection: the request ends without any response. */
	drop: () => void;
};
let reads: Read[] = [];
let queryClient: QueryClient;
let view: ReactTestRenderer | undefined;

beforeEach(() => {
	reads = [];
	sharing.platform.OS = "ios";
	sharing.deferClose = false;
	sharing.finishClose = undefined;
	sharing.share.mockReset().mockResolvedValue({ action: "shared" });
	sharing.capture.mockClear();
	sharing.captureException.mockClear();
	sharing.errorToast.mockClear();
	auth.user = { did: "did:plc:one" };
	client.setConfig({ baseUrl: "https://api.test" });
	vi.stubGlobal("fetch", async (request: Request) => {
		const { pathname, searchParams } = new URL(request.url);
		const body = request.method === "GET" ? null : await request.json();
		return new Promise<Response>((resolve, reject) => {
			reads.push({
				path: pathname,
				mediaId: searchParams.get("mediaId"),
				method: request.method,
				body,
				answer: (value) => resolve(Response.json(value)),
				fail: () => resolve(new Response("{}", { status: 503 })),
				drop: () => reject(new TypeError("Network request failed")),
			});
		});
	});
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
	});
});
afterEach(async () => {
	await act(async () => view?.unmount());
	view = undefined;
	queryClient.clear();
	vi.unstubAllGlobals();
});

/** Lets answers reach the hooks: TanStack Query tells them on the next timer. */
const step = (run: () => unknown = () => {}) =>
	act(async () => {
		await run();
		for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done));
	});
const render = (ui: ReactNode) =>
	step(() => {
		const tree = (
			<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
		);
		if (view) view.update(tree);
		else view = create(tree);
	});

const text = (node: ReactTestInstance | string): string =>
	typeof node === "string"
		? node
		: node.children.map(text).filter(Boolean).join(" ").trim();
const all = (name: string) =>
	view?.root.findAll((node) => (node.type as unknown) === name) ?? [];
const screenText = () => (view ? text(view.root) : "");
const button = (label: string | RegExp) =>
	all("Pressable").find((node) => {
		const name = node.props.accessibilityLabel ?? text(node);
		return typeof label === "string" ? name === label : label.test(name);
	});
const tap = (label: string | RegExp) => {
	const target = button(label);
	if (!target) throw new Error(`No button ${label} in: ${screenText()}`);
	if (target.props.disabled) throw new Error(`${label} is disabled`);
	// Not awaited: a handler may wait for a write the test answers later.
	return step(() => void target.props.onPress({ stopPropagation: () => {} }));
};
const pending = (
	kind: "/notes" | "/ratings" | "/lists" | "/library",
	mediaId?: string,
) =>
	reads.filter(
		(read) =>
			read.method === "GET" &&
			read.path.startsWith(kind) &&
			(!mediaId || read.mediaId === mediaId),
	);
const latest = (kind: Parameters<typeof pending>[0], mediaId?: string) => {
	const read = pending(kind, mediaId).at(-1);
	if (!read) throw new Error(`No ${kind} read`);
	return read;
};
const writes = () => reads.filter((read) => read.method !== "GET");
const input = () => all("Input")[0]?.props;
const answerLists = (value: { memberships: unknown[]; lists: unknown[] }) =>
	step(() => {
		for (const read of pending("/lists"))
			read.answer(
				read.path.includes("membership") ? value.memberships : value.lists,
			);
	});
const failLists = () =>
	step(() => {
		for (const read of pending("/lists")) read.fail();
	});
const watchlist = { id: "l1", slug: "watchlist", name: "Watchlist" };

const card = (id = 42) => (
	<MediaCard item={{ id, type: "movie", title: `Movie ${id}` }} actions />
);
const bar = (id = 42) => (
	<MediaActionBar type="movie" id={String(id)} title={`Movie ${id}`} />
);
const openCard = () =>
	step(() =>
		all("Pressable")
			.find((node) => node.props.onLongPress)
			?.props.onLongPress(),
	);
const openBar = () =>
	step(() =>
		all("Pressable")
			.find((node) => node.props.className?.includes("size-8"))
			?.props.onPress({ stopPropagation: () => {} }),
	);

describe.each([
	["poster", card, openCard],
	["feed card", bar, openBar],
])("%s quick actions", (_name, ui, open) => {
	it("holds the note and Rating back until the existing ones have loaded", async () => {
		await render(ui());
		await open();

		for (const row of ["Note Loading…", "Rate Loading…"]) {
			expect(button(row)?.props.disabled).toBe(true);
			expect(button(row)?.props.accessibilityState).toMatchObject({
				disabled: true,
				busy: true,
			});
		}
		expect(screenText()).not.toContain("Add note");

		await step(() => {
			latest("/notes").answer({ id: "n1", content: "Rewatch in IMAX" });
			latest("/ratings").answer({ id: "r1", rating: 8 });
		});
		expect(button("Rate")?.props.disabled).toBeFalsy();
		await tap("Edit note");
		expect(input()?.value).toBe("Rewatch in IMAX");
	});

	it("offers a new note only once the read says there is none", async () => {
		await render(ui());
		await open();
		await step(() => latest("/notes").answer(null));
		await tap("Add note");
		expect(input()?.value).toBe("");
	});

	it("says a read failed and reads again on request", async () => {
		await render(ui());
		await open();
		await step(() => {
			latest("/notes").fail();
			latest("/ratings").fail();
		});
		await tap("Couldn’t load your note. Try again");
		await tap("Couldn’t load your rating. Try again");
		expect(button("Note Loading…")?.props.disabled).toBe(true);
		expect(button("Rate Loading…")?.props.disabled).toBe(true);
		expect(pending("/notes")).toHaveLength(2);

		await step(() => {
			latest("/notes").answer({ id: "n1", content: "Mine" });
			latest("/ratings").answer({ id: "r1", rating: 8 });
		});
		expect(button("Edit note")).toBeDefined();
		await tap("Rate");
		expect(screenText()).toContain("8");
		expect(screenText()).not.toContain("Choose a rating");
	});

	it("never offers an empty note or Rating offline", async () => {
		await render(ui());
		await open();
		await step(() => {
			latest("/notes").drop();
			latest("/ratings").drop();
		});
		expect(button("Couldn’t load your note. Try again")).toBeDefined();
		expect(button("Couldn’t load your rating. Try again")).toBeDefined();
		expect(button("Add note")).toBeUndefined();
		expect(button("Rate")).toBeUndefined();
	});

	it("does not call failed Lists having none, and reads them again on request", async () => {
		await render(ui());
		await open();
		await tap("Add to list");
		expect(all("Skeleton")).toHaveLength(1);
		await failLists();
		expect(screenText()).toContain("Couldn’t load your lists");
		expect(screenText()).not.toContain("You have no lists yet");

		await tap("Try again");
		expect(all("Skeleton")).toHaveLength(1);
		await answerLists({ memberships: [], lists: [watchlist] });
		expect(screenText()).toContain("Watchlist");
	});

	it("offers another try as soon as one Lists read fails", async () => {
		await render(ui());
		await open();
		await tap("Add to list");
		await step(() => pending("/lists")[0]?.fail());
		expect(screenText()).toContain("Couldn’t load your lists");
	});

	it("shows what was saved even when the refresh after it fails", async () => {
		await render(ui());
		await open();
		await step(() => {
			latest("/notes").answer(null);
			latest("/ratings").answer(null);
		});
		await tap("Add note");
		await step(() => input()?.onChangeText("First"));
		await tap("Save");
		await step(() => writes()[0]?.answer({ id: "n1", content: "First" }));
		await step(() => latest("/notes").fail());
		await open();
		await tap("Rate");
		await tap("Rate 8 out of 10");
		await step(() => writes()[1]?.answer({ id: "r1", rating: 8 }));
		await step(() => latest("/ratings").fail());
		expect(screenText()).not.toContain("Choose a rating");
		await step(() =>
			all("Sheet")[0]
				?.findAllByProps({ className: "flex-1" })[0]
				?.props.onPress(),
		);
		await open();
		await tap("Edit note");
		expect(input()?.value).toBe("First");
	});

	it("keeps the note editor and its text until the save has worked", async () => {
		await render(ui());
		await open();
		await step(() => latest("/notes").answer(null));
		await tap("Add note");
		await step(() => input()?.onChangeText("My draft"));
		await tap("Save");
		await step(() => writes()[0].fail());
		expect(input()?.value).toBe("My draft");

		await tap("Save");
		await step(() => writes()[1].answer({ id: "n1", content: "My draft" }));
		expect(input()).toBeUndefined();
	});

	it("leaves a reopened note editor alone when the earlier save finishes", async () => {
		await render(ui());
		await open();
		await step(() => latest("/notes").answer(null));
		await tap("Add note");
		await step(() => input()?.onChangeText("My draft"));
		await tap("Save");
		await step(() => all("Editor-close")[0]?.props.onPress());
		await open();
		await tap("Add note");
		await step(() => writes()[0].answer({ id: "n1", content: "My draft" }));
		expect(input()).toBeDefined();
	});

	it("keeps the read going through a quick close and reopen", async () => {
		await render(ui());
		await open();
		await step(() =>
			all("Sheet")[0]
				?.findAllByProps({ className: "flex-1" })[0]
				?.props.onPress(),
		);
		expect(all("Sheet")).toHaveLength(0);
		await step(() => latest("/notes").answer({ id: "n1", content: "Mine" }));
		await open();
		expect(button("Edit note")).toBeDefined();
		expect(pending("/notes")).toHaveLength(1);
	});

	it("closes the note editor when the list reuses it for another title", async () => {
		await render(ui(42));
		await open();
		await step(() => latest("/notes").answer(null));
		await tap("Add note");
		await step(() => input()?.onChangeText("About 42"));

		await render(ui(43));
		expect(all("Sheet")).toHaveLength(0);

		await render(ui(42));
		expect(all("Sheet")).toHaveLength(0);
		await render(ui(43));
		await open();
		expect(button("Note Loading…")).toBeDefined();
		await step(() => latest("/notes", "43").answer(null));
		await tap("Add note");
		expect(input()?.value).toBe("");
		expect(writes()).toHaveLength(0);
	});

	it("closes the editor on sign-out and leaves it closed for the next User", async () => {
		await render(ui());
		await open();
		await step(() => latest("/notes").answer(null));
		await tap("Add note");
		await step(() => input()?.onChangeText("Private to one"));

		auth.user = null;
		queryClient.clear();
		await render(ui());
		expect(all("Sheet")).toHaveLength(0);
		auth.user = { did: "did:plc:two" };
		await render(ui());
		expect(all("Sheet")).toHaveLength(0);
	});
});

it("drops a late callback from the title a card showed before", () => {
	let state!: ReturnType<typeof useOwnedState<boolean>>;
	function Fixture({ owner }: { owner: string }) {
		state = useOwnedState(owner, false);
		return null;
	}
	let fixture!: ReactTestRenderer;
	act(() => {
		fixture = create(<Fixture owner="a" />);
	});
	const setForA = state[1];
	act(() => fixture.update(<Fixture owner="b" />));
	act(() => state[1](true));
	act(() => setForA(false));
	expect(state[0]).toBe(true);
	act(() => fixture.unmount());
});

it("does not read for a title a reused poster has not been pressed for", async () => {
	await render(card(42));
	await openCard();
	await render(card(43));
	expect(pending("/notes", "42")).toHaveLength(1);
	expect(pending("/notes", "43")).toHaveLength(0);
});

describe("feed card reads", () => {
	const menuReads = () => reads.map((read) => read.path.split("/")[1]).sort();
	const everyMenuRead = ["lists", "lists", "notes", "ratings", "reviews"];
	const pressIn = () =>
		step(() =>
			all("Pressable")
				.find((node) => node.props.onPressIn)
				?.props.onPressIn(),
		);

	it("wait for a finger on the menu button", async () => {
		await render(bar());
		expect(reads).toHaveLength(0);

		await pressIn();
		expect(menuReads()).toEqual(everyMenuRead);
		expect(all("Sheet")).toHaveLength(0);

		await openBar();
		expect(menuReads()).toEqual(everyMenuRead);
	});

	it("start when a screen reader activates the button without a press-in", async () => {
		await render(bar());
		await openBar();
		expect(menuReads()).toEqual(everyMenuRead);
	});

	it("do not start for a title a reused card has not been pressed for", async () => {
		await render(bar(42));
		await openBar();
		await render(bar(43));
		expect(pending("/notes", "42")).toHaveLength(1);
		expect(pending("/notes", "43")).toHaveLength(0);
	});
});

describe("detail screen", () => {
	const target = { mediaType: "movie", mediaId: "42" } as const;

	const link = {
		url: "https://example.test/movies/42/test-title",
		title: "Test title",
	};

	it("shares a movie from More after the sheet has closed on iOS", async () => {
		sharing.deferClose = true;
		await render(<MoreActionsButton target={target} share={link} />);
		await tap("More actions");
		await tap("Share");
		expect(sharing.share).not.toHaveBeenCalled();
		await step(() => sharing.finishClose?.());
		expect(sharing.share).toHaveBeenCalledOnce();
		expect(sharing.share).toHaveBeenCalledWith({ url: link.url });
		expect(sharing.capture).toHaveBeenCalledWith(
			"share_completed",
			expect.objectContaining({ surface: "media_detail" }),
		);
	});

	it("drops a queued share when the film changes before the More sheet closes", async () => {
		sharing.deferClose = true;
		await render(<MoreActionsButton target={target} share={link} />);
		await tap("More actions");
		await tap("Share");
		await render(
			<MoreActionsButton
				target={{ ...target, mediaId: "43" }}
				share={{ url: "https://example.test/movies/43/other", title: "Other" }}
			/>,
		);
		await step(() => sharing.finishClose?.());
		expect(sharing.share).not.toHaveBeenCalled();
	});

	it("preserves Android sharing and does not report a cancellation as a failure", async () => {
		sharing.platform.OS = "android";
		sharing.share.mockResolvedValue({ action: "dismissed" });
		await render(<MoreActionsButton target={target} share={link} />);
		await tap("More actions");
		await tap("Share");
		expect(sharing.share).toHaveBeenCalledWith({
			message: link.url,
			title: link.title,
		});
		expect(sharing.captureException).not.toHaveBeenCalled();
		expect(sharing.errorToast).not.toHaveBeenCalled();
		expect(sharing.capture).toHaveBeenCalledWith(
			"share_dismissed",
			expect.objectContaining({ surface: "media_detail" }),
		);
	});

	it("reports a native rejection without the title, URL or native error text", async () => {
		sharing.share.mockRejectedValue(new Error("private native error"));
		await render(<MoreActionsButton target={target} share={link} />);
		await tap("More actions");
		await tap("Share");
		expect(sharing.errorToast).toHaveBeenCalledWith(
			"Couldn’t open sharing. Try again.",
		);
		expect(sharing.captureException).toHaveBeenCalledWith(
			new Error("Native media share failed"),
			{ surface: "media_detail", entry_point: "more", platform_os: "ios" },
		);
		expect(JSON.stringify(sharing.captureException.mock.calls)).not.toContain(
			link.url,
		);
	});

	it("holds the note and Favorites back in More, then retries what failed", async () => {
		await render(<MoreActionsButton target={target} />);
		await tap("More actions");
		expect(button("Note Loading…")?.props.disabled).toBe(true);
		expect(button("Favorites Loading…")?.props.disabled).toBe(true);
		expect(screenText()).not.toContain("Add to a list");

		await step(() => latest("/notes").fail());
		await failLists();
		await tap("Couldn’t load your note. Try again");
		await tap("Couldn’t load Favorites. Try again");
		await step(() => latest("/notes").answer({ id: "n1", content: "Mine" }));
		await answerLists({ memberships: [], lists: [watchlist] });
		expect(button("Add to Favorites")?.props.disabled).toBeFalsy();
		await tap("Edit note");
		expect(input()?.value).toBe("Mine");
	});

	it("does not call a failed Library read owning nothing", async () => {
		await render(<MoreActionsButton target={target} />);
		await tap("More actions");
		expect(button("Library")).toBeDefined();
		await tap("Library");
		expect(button("Blu-ray")).toBeUndefined();
		await step(() => latest("/library").fail());
		expect(screenText()).toContain("Couldn’t load your library");
		expect(button("Blu-ray")).toBeUndefined();

		await tap("Try again");
		await step(() => latest("/library").answer([{ format: "bluray" }]));
		// A checkbox, so a screen reader says which formats are owned.
		const format = (label: string) => button(label)?.props;
		expect(format("Blu-ray")).toMatchObject({
			accessibilityRole: "checkbox",
			accessibilityState: { checked: true },
		});
		expect(format("DVD")?.accessibilityState).toEqual({ checked: false });
	});

	it("starts the next title without the Box set typed for the last one", async () => {
		const openLibrary = async () => {
			await tap("More actions");
			await tap("Library");
		};
		await render(<MoreActionsButton target={target} />);
		await openLibrary();
		await step(() => input()?.onChangeText("Trilogy"));
		expect(input()?.value).toBe("Trilogy");
		await render(<MoreActionsButton target={{ ...target, mediaId: "43" }} />);
		await openLibrary();
		expect(input()?.value).toBe("");
	});

	it("does not offer to add to the Watchlist before membership is known", async () => {
		await render(<WatchlistButton {...target} />);
		expect(button("Watchlist, loading")?.props.disabled).toBe(true);
		await failLists();
		await tap("Couldn’t load your Watchlist. Try again");
		expect(writes()).toHaveLength(0);
		await answerLists({ memberships: [], lists: [watchlist] });
		expect(button("Add to Watchlist")?.props.disabled).toBeFalsy();
	});

	it("retries a failed Rating instead of opening the editor as unrated", async () => {
		await render(<RateReviewButton {...target} />);
		await step(() => {
			latest("/ratings").fail();
			for (const read of reads)
				if (read.path.startsWith("/reviews")) read.answer({ items: [] });
		});
		await tap("Couldn’t load your rating. Try again");
		expect(all("ReviewEditor")[0]?.props.visible).toBe(false);
		await step(() => latest("/ratings").answer({ id: "r1", rating: 8 }));
		await tap("Your rating: 8 out of 10. Rate and review");
		expect(all("ReviewEditor")[0]?.props).toMatchObject({
			visible: true,
			rating: 8,
		});

		await render(<RateReviewButton {...target} mediaId="43" />);
		expect(all("ReviewEditor")[0]?.props.visible).toBe(false);
	});

	it("offers the Rating retry while the reviews are still loading", async () => {
		await render(<RateReviewButton {...target} />);
		await step(() => latest("/ratings").fail());
		await tap("Couldn’t load your rating. Try again");
		expect(pending("/ratings")).toHaveLength(2);
	});
});

// Two answers can arrive in either order, so writes for one title take turns.
it("sends a second Rating only after the first has been answered", async () => {
	let hook!: ReturnType<typeof useReview>;
	const Probe = () => {
		hook = useReview({ mediaType: "movie", mediaId: "42" });
		return null;
	};
	await render(<Probe />);
	await step(() => latest("/ratings").answer(null));
	await step(() => {
		void hook.setRating(3);
		void hook.setRating(8);
	});
	expect(writes()).toHaveLength(1);
	await step(() => writes()[0].answer({ id: "r1", rating: 3 }));
	expect(writes()).toHaveLength(2);
	await step(() => writes()[1].answer({ id: "r1", rating: 8 }));
	await step(() => latest("/ratings").fail());
	expect(hook.rating).toBe(8);
});

it("keeps the last note saved, whichever editor saved it", async () => {
	const hooks: ReturnType<typeof useNote>[] = [];
	const Probe = ({ at }: { at: number }) => {
		hooks[at] = useNote({ mediaType: "movie", mediaId: "42" });
		return null;
	};
	await render(
		<>
			<Probe at={0} />
			<Probe at={1} />
		</>,
	);
	await step(() => latest("/notes").answer(null));
	await step(() => {
		void hooks[0].saveNote("First");
		void hooks[1].saveNote("Second");
	});
	expect(writes()).toHaveLength(1);
	await step(() => writes()[0].answer({ id: "n1", content: "First" }));
	await step(() => writes()[1].answer({ id: "n1", content: "Second" }));
	await step(() => latest("/notes").fail());
	expect(hooks[0].note?.content).toBe("Second");
});

it("does not open the review editor while the reviews read is paused", async () => {
	const key = ratingsControllerGetRatingQueryKey({
		path: { userDid: "did:plc:one" },
		query: { mediaType: "movie", mediaId: "42" },
	});
	queryClient.setQueryData(key, { id: "r1", rating: 8 } as never);
	onlineManager.setOnline(false);
	try {
		await render(<RateReviewButton mediaType="movie" mediaId="42" />);
		expect(button(/Rate and review/)?.props.disabled).toBe(true);
	} finally {
		onlineManager.setOnline(true);
	}
});

// Season 0 holds the specials, so a dropped zero would split the queue.
it("queues a special's note writes from the Notes tab and its own page together", async () => {
	const special = { mediaType: "show", mediaId: "7" } as const;
	let page!: ReturnType<typeof useNote>;
	const EpisodePage = () => {
		page = useNote({ ...special, seasonNumber: 0, episodeNumber: 1 });
		return null;
	};
	await render(
		<>
			<EpisodePage />
			<NotesTab userDid="did:plc:one" isOwner />
		</>,
	);
	const note = {
		id: "n1",
		content: "Old",
		mediaType: "episode",
		mediaId: "7",
		seasonNumber: 0,
		episodeNumber: 1,
		updatedAt: "2026-07-20T00:00:00.000Z",
	};
	await step(() => {
		for (const read of pending("/notes"))
			read.answer(
				read.path.endsWith("/notes")
					? { items: [note], page: 1, hasNextPage: false }
					: note,
			);
	});
	await step(() => void page.saveNote("From the page"));
	await tap("Edit note");
	await step(() => input()?.onChangeText("From the tab"));
	await tap("Save");
	expect(writes()).toHaveLength(1);
	await step(() => writes()[0].answer({ ...note, content: "From the page" }));
	expect(writes()).toHaveLength(2);
});

it("answers a note save tried offline instead of holding it", async () => {
	let hook!: ReturnType<typeof useNote>;
	const Probe = () => {
		hook = useNote({ mediaType: "movie", mediaId: "42" });
		return null;
	};
	await render(<Probe />);
	await step(() => latest("/notes").answer(null));
	onlineManager.setOnline(false);
	try {
		let saved: boolean | undefined;
		await step(() => {
			void hook.saveNote("Mine").then((result) => {
				saved = result;
			});
		});
		await step(() => writes()[0].fail());
		expect(saved).toBe(false);
	} finally {
		onlineManager.setOnline(true);
	}
});

describe.each([
	["show", undefined],
	["Season", 2],
	["specials (Season 0)", 0],
])("shelf row of a %s card", (_name, seasonNumber) => {
	it("waits for progress, and reads it again after a failure", async () => {
		vi.clearAllMocks();
		const progressReads = () =>
			reads.filter((read) => read.path === "/shows/progress");
		await render(
			<MediaCard
				item={{ id: 7, type: "show", title: "Severance", seasonNumber }}
				actions
			/>,
		);
		await openCard();
		expect(button("Shelf Loading…")?.props.disabled).toBe(true);
		expect(button(/Add to shelf Loading/)).toBeUndefined();

		await step(() => progressReads()[0].fail());
		await tap("Couldn’t load your progress. Try again");
		expect(progressReads()).toHaveLength(2);
		expect(button("Shelf Loading…")?.props.disabled).toBe(true);
		expect(marks.markShowWatched).not.toHaveBeenCalled();
		expect(marks.markSeasonWatched).not.toHaveBeenCalled();

		const unwatched = {
			state: "unwatched",
			episodesWatched: 0,
			episodesTotal: 9,
			remainingEpisodes: 9,
			percentage: 0,
		};
		await step(() =>
			progressReads()[1].answer({
				items: [
					{
						...unwatched,
						showId: "7",
						seasons: [{ ...unwatched, seasonNumber: 2 }],
					},
				],
			}),
		);
		const row = all("Sheet")[0].findAll(
			(node) =>
				(node.type as unknown) === "Pressable" &&
				/shelf|progress/i.test(text(node)),
		);
		if (seasonNumber === 0) {
			expect(row).toEqual([]);
			return;
		}
		expect(row).toHaveLength(1);
		await step(() => row[0].props.onPress());
		if (seasonNumber)
			expect(marks.markSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
		else expect(marks.markShowWatched).toHaveBeenCalledOnce();
	});
});

it("keeps the cards usable whose own progress batch loaded", async () => {
	// 51 shows take two requests: 100 to 149, and 150.
	const showIds = Array.from({ length: 51 }, (_, index) => 100 + index);
	const progressReads = () =>
		reads.filter((read) => read.path === "/shows/progress");
	const progress = (showId: number) => ({
		items: [
			{
				showId: String(showId),
				state: "unwatched",
				episodesWatched: 0,
				episodesTotal: 9,
				remainingEpisodes: 9,
				percentage: 0,
				seasons: [],
			},
		],
	});
	await render(
		<ShowProgressScope showIds={showIds}>
			{[100, 150].map((id) => (
				<MediaCard
					key={id}
					item={{ id, type: "show", title: `Show ${id}` }}
					actions
				/>
			))}
		</ShowProgressScope>,
	);
	await step(() => {
		for (const node of all("Pressable")) node.props.onLongPress?.();
	});
	const shelfRow = (sheet: number) =>
		all("Sheet")[sheet].findAll(
			(node) =>
				(node.type as unknown) === "Pressable" &&
				/shelf|progress/i.test(text(node)),
		)[0];
	expect(progressReads()).toHaveLength(2);
	await step(() => {
		progressReads()[0].answer(progress(100));
		progressReads()[1].fail();
	});
	expect(text(shelfRow(0))).toBe("Add to shelf");
	expect(text(shelfRow(1))).toBe("Couldn’t load your progress Try again");

	// Reading the failed batch again leaves the loaded one alone.
	await step(() => shelfRow(1).props.onPress());
	expect(progressReads()).toHaveLength(3);
	expect(text(shelfRow(0))).toBe("Add to shelf");
	expect(shelfRow(0).props.disabled).toBeFalsy();
	expect(text(shelfRow(1))).toBe("Shelf Loading…");

	await step(() => progressReads()[2].answer(progress(150)));
	expect(text(shelfRow(1))).toBe("Add to shelf");
});

it("follows its Season's progress while its own props stay the same", async () => {
	const progressReads = () =>
		reads.filter((read) => read.path === "/shows/progress");
	const progress = (state: string, episodesWatched: number) => {
		const counts = {
			state,
			episodesWatched,
			episodesTotal: 9,
			remainingEpisodes: 9 - episodesWatched,
			percentage: 0,
		};
		const seasons = [{ ...counts, seasonNumber: 2 }];
		// The show itself stays the same: only the Season changes.
		return {
			items: [{ ...counts, state: "partial", showId: "7", seasons }],
		};
	};
	const item = { id: 7, type: "show", title: "Severance", seasonNumber: 2 };
	const children = <MediaCard item={item as never} actions />;
	await render(<ShowProgressScope showIds={[7]}>{children}</ShowProgressScope>);
	await step(() => progressReads()[0].answer(progress("unwatched", 0)));
	expect(button("Add to shelf")).toBeDefined();

	await step(() => void queryClient.invalidateQueries());
	await step(() => progressReads()[1].answer(progress("complete", 9)));
	expect(button("Remove from shelf")).toBeDefined();
});
