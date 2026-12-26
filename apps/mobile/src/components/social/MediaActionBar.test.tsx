import { client } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type PropsWithChildren } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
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
	View: host("View"),
}));
vi.mock("expo-haptics", () => ({}));
vi.mock("lucide-react-native", () => ({
	Check: host("Check"),
	MoreHorizontal: host("MoreHorizontal"),
	Plus: host("Plus"),
}));
vi.mock("@/components/detail/NoteEditorSheet", () => ({
	NoteEditorSheet: host("NoteEditor"),
}));
vi.mock("@/components/detail/RatingSheet", () => ({
	RatingSheet: host("Rating"),
}));
vi.mock("@/components/lists/AddToListSheet", () => ({
	AddToListSheet: host("Lists"),
}));
vi.mock("@/components/media/MediaQuickActionsSheet", () => ({
	MediaQuickActionsSheet: host("Menu"),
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
let answerNote: (response: Response) => void = () => {};
let queryClient: QueryClient;
let view: ReactTestRenderer;

beforeEach(async () => {
	requests.length = 0;
	client.setConfig({ baseUrl: "https://api.test" });
	vi.stubGlobal("fetch", async (request: Request) => {
		const { pathname } = new URL(request.url);
		requests.push(pathname.split("/")[1] ?? "");
		if (pathname.startsWith("/notes")) {
			return new Promise<Response>((resolve) => {
				answerNote = resolve;
			});
		}
		if (pathname.startsWith("/ratings"))
			return Response.json({ id: "r1", rating: 8 });
		if (pathname.startsWith("/reviews")) return Response.json({ items: [] });
		return Response.json([]);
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

const propsOf = (name: string) =>
	view.root.find((node) => (node.type as unknown) === name).props;
const more = () =>
	view.root.find(
		(node) =>
			(node.type as unknown) === "Pressable" && "onPressIn" in node.props,
	).props;
const press = { stopPropagation: () => {} };
const menuReads = ["lists", "lists", "notes", "ratings", "reviews"];

it("reads only what the bar itself shows until the menu is pressed", async () => {
	expect(requests).toEqual(["movies"]);

	await act(async () => more().onPressIn());

	expect(requests.slice(1).sort()).toEqual(menuReads);
	expect(propsOf("Menu").visible).toBe(false);
});

it("starts the reads when a screen reader activates the menu without a press-in", async () => {
	await act(async () => more().onPress(press));

	expect(requests.slice(1).sort()).toEqual(menuReads);
	expect(propsOf("Menu").visible).toBe(true);
	await vi.waitFor(() => expect(propsOf("Rating").rating).toBe(8));
});

it("holds the note action back until the existing note has loaded", async () => {
	await act(async () => more().onPress(press));
	expect(propsOf("Menu")).toMatchObject({ noteDisabled: true, hasNote: false });

	await act(async () =>
		answerNote(Response.json({ id: "n1", content: "Rewatch in IMAX" })),
	);

	await vi.waitFor(() =>
		expect(propsOf("Menu")).toMatchObject({
			noteDisabled: false,
			hasNote: true,
		}),
	);
	expect(propsOf("NoteEditor").initialContent).toBe("Rewatch in IMAX");
});

it("keeps the note action back after a failed read and asks again on the next press", async () => {
	await act(async () => more().onPress(press));
	await act(async () => answerNote(new Response("{}", { status: 503 })));
	await act(async () => {
		await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
		// TanStack Query tells its hooks on the next timer.
		await new Promise((resolve) => setTimeout(resolve));
	});
	expect(propsOf("Menu")).toMatchObject({ noteDisabled: true });

	await act(async () => more().onPress(press));
	expect(requests.filter((path) => path === "notes")).toHaveLength(2);
	await act(async () => answerNote(Response.json(null)));

	await vi.waitFor(() =>
		expect(propsOf("Menu")).toMatchObject({
			noteDisabled: false,
			hasNote: false,
		}),
	);
});
