import { client } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type PropsWithChildren } from "react";
import {
	act,
	create,
	type ReactTestInstance,
	type ReactTestRenderer,
} from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MediaActionBar } from "./MediaActionBar";

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	ActivityIndicator: host("ActivityIndicator"),
	Linking: {},
	Pressable: host("Pressable"),
	ScrollView: host("ScrollView"),
	View: host("View"),
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("lucide-react-native", () => ({
	Check: host("Check"),
	ListPlus: host("ListPlus"),
	MoreHorizontal: host("MoreHorizontal"),
	Pencil: host("Pencil"),
	Play: host("Play"),
	Plus: host("Plus"),
	Star: host("Star"),
	StickyNote: host("StickyNote"),
	X: host("X"),
}));
vi.mock("@/components/detail/NoteEditorSheet", () => ({
	NoteEditorSheet: host("NoteEditor"),
}));
vi.mock("@/components/detail/RatingSheet", () => ({
	RatingSheet: host("Rating"),
}));
// The menu and the Lists sheet are the real ones; only their Modal is not.
vi.mock("@/components/ui/bottom-sheet-modal", () => ({
	BottomSheetModal: ({
		visible,
		children,
	}: PropsWithChildren<{ visible: boolean }>) =>
		visible ? createElement("Sheet", null, children) : null,
}));
vi.mock("@/components/ui/skeletons", () => ({
	ListRowsSkeleton: host("Skeleton"),
}));
vi.mock("@/lib/use-watching-check-in", () => ({
	confirmWatchingCheckIn: vi.fn(),
	useWatchingCheckIn: () => ({}),
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({}) }));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:test" } }),
}));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/use-confirm-remove-watches", () => ({
	useConfirmRemoveWatches: () => vi.fn(),
}));
vi.mock("@/lib/use-watch-actions", () => ({ useWatchActions: () => ({}) }));
vi.mock("@/theme/colors", () => ({ useThemeColors: () => ({}) }));

const requests: string[] = [];
/** Answers for a path other than the defaults, taken once per request. */
const answers: Record<string, (() => Response | Promise<Response>)[]> = {};
const defaults: Record<string, unknown> = {
	ratings: { id: "r1", rating: 8 },
	reviews: { items: [] },
	notes: { id: "n1", content: "Rewatch in IMAX" },
};
const failed = () => new Response("{}", { status: 503 });
let queryClient: QueryClient;
let view: ReactTestRenderer;

beforeEach(async () => {
	requests.length = 0;
	for (const path of Object.keys(answers)) delete answers[path];
	client.setConfig({ baseUrl: "https://api.test" });
	vi.stubGlobal("fetch", async (request: Request) => {
		const path = new URL(request.url).pathname.split("/")[1] ?? "";
		requests.push(path);
		return answers[path]?.shift()?.() ?? Response.json(defaults[path] ?? []);
	});
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	await act(async () => {
		view = create(
			<QueryClientProvider client={queryClient}>
				<MediaActionBar type="movie" id="42" title="Dune" />
			</QueryClientProvider>,
		);
	});
});

afterEach(async () => {
	await act(async () => view.unmount());
	queryClient.clear();
	vi.unstubAllGlobals();
});

const all = (name: string) =>
	view.root.findAll((node) => (node.type as unknown) === name);
const propsOf = (name: string) => all(name)[0]?.props ?? {};
const text = (node: ReactTestInstance): string =>
	node.children
		.map((child) => (typeof child === "string" ? child : text(child)))
		.join("");
const row = (label: string) =>
	all("Pressable").find((node) => text(node) === label)?.props;
const more = () =>
	all("Pressable").find((node) => "onPressIn" in node.props)?.props ?? {};
const press = () =>
	act(async () => more().onPress({ stopPropagation: () => {} }));
/** Waits until every read has answered and the hooks have been told. */
const settle = () =>
	act(async () => {
		await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
		// TanStack Query tells its hooks on the next timer.
		await new Promise((resolve) => setTimeout(resolve));
	});
const menuReads = ["lists", "lists", "notes", "ratings", "reviews"];

it("reads only what the bar itself shows until the menu is pressed", async () => {
	expect(requests).toEqual(["movies"]);

	await act(async () => more().onPressIn());

	expect(requests.slice(1).sort()).toEqual(menuReads);
	expect(all("Sheet")).toHaveLength(0);
});

it("starts the reads when a screen reader activates the menu without a press-in", async () => {
	await press();

	expect(requests.slice(1).sort()).toEqual(menuReads);
	expect(all("Sheet")).toHaveLength(1);
});

it("holds Rate and the note back until the existing ones have loaded", async () => {
	const release: (() => void)[] = [];
	for (const path of ["ratings", "notes"]) {
		answers[path] = [
			() =>
				new Promise((resolve) => {
					release.push(() => resolve(Response.json(defaults[path])));
				}),
		];
	}
	await press();
	expect(row("Rate")?.disabled).toBe(true);
	expect(row("Add note")?.disabled).toBe(true);

	for (const answer of release) answer();
	await settle();

	expect(row("Rate")?.disabled).toBe(false);
	expect(row("Edit note")?.disabled).toBe(false);
	expect(propsOf("Rating").rating).toBe(8);
	expect(propsOf("NoteEditor").initialContent).toBe("Rewatch in IMAX");
});

it("keeps them back after a failed read and asks again on the next press", async () => {
	answers.ratings = [failed, () => Response.json(null)];
	answers.notes = [failed, () => Response.json(null)];
	await press();
	await settle();
	expect(row("Rate")?.disabled).toBe(true);
	expect(row("Add note")?.disabled).toBe(true);

	await press();
	await settle();

	expect(requests.filter((path) => path === "ratings")).toHaveLength(2);
	expect(requests.filter((path) => path === "notes")).toHaveLength(2);
	expect(row("Rate")?.disabled).toBe(false);
	expect(row("Add note")?.disabled).toBe(false);
});

it("does not call a failed Lists read having no Lists, and recovers on reopening", async () => {
	let down = true;
	answers.lists = Array.from(
		{ length: 20 },
		() => () => (down ? failed() : Response.json([])),
	);
	const openLists = async () => {
		await press();
		await act(async () => row("Add to list")?.onPress());
	};
	// The sheet reads again once it is open, so wait for what it ends on.
	const sheetEndsOn = (message: string) =>
		act(async () => {
			await vi.waitFor(() => expect(text(view.root)).toContain(message));
		});
	await openLists();
	await sheetEndsOn("Couldn’t load your lists");
	expect(text(view.root)).not.toContain("You have no lists yet");

	down = false;
	const backdrop = all("Sheet")[0]?.findAll(
		(node) => node.props.className === "flex-1" && "onPress" in node.props,
	)[0];
	await act(async () => backdrop?.props.onPress());
	expect(all("Sheet")).toHaveLength(0);
	await openLists();
	await sheetEndsOn("You have no lists yet");
});
