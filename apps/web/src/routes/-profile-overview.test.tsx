import {
	client,
	invalidateWatchActivityQueries,
	listsControllerGetPublicUserListQueryKey,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useListActions } from "#/lib/hooks/useListActions";

const did = "did:plc:owner";
const viewer = vi.hoisted(() => ({ did: "did:plc:owner" }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: viewer.did } }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("#/components/ActionableMediaCard", () => ({
	default: ({ title, watchCount }: { title: string; watchCount?: number }) => (
		<div data-testid="poster">{`${title} x${watchCount}`}</div>
	),
}));

import { Route } from "./profile.$handle/index";

const config = client.getConfig();
/** The Watchlist as the API holds it: media ids in List order. */
let watchlist: string[];
let watched: Set<string>;
let isPrivate: boolean;
let servedItems: number[];

/** Answers like the API: a List without `pageSize` comes back whole. */
async function api(input: RequestInfo | URL, init?: RequestInit) {
	const request = new Request(input, init);
	const { pathname, searchParams } = new URL(request.url);
	const path = decodeURIComponent(pathname);
	if (request.method === "POST" && path === "/lists/watchlist/items") {
		watchlist.push((await request.json()).mediaId);
		return Response.json({});
	}
	if (request.method === "DELETE") {
		watchlist = watchlist.filter((id) => !path.endsWith(`/${id}`));
		return Response.json({});
	}
	if (path.startsWith("/users/") && path.includes("owner.test")) {
		return Response.json({ did, handle: "owner.test", watchesPublic: true });
	}
	if (path === `/lists/user/${did}`) {
		return Response.json(
			isPrivate ? [] : [{ slug: "watchlist", itemCount: watchlist.length }],
		);
	}
	if (path === `/lists/user/${did}/watchlist`) {
		const pageSize = Number(searchParams.get("pageSize")) || watchlist.length;
		const items = watchlist.slice(0, pageSize).map((id) => ({
			id,
			mediaId: id,
			mediaType: "movie",
			media: { title: `Movie ${id}` },
			watchCount: watched.has(id) ? 1 : 0,
		}));
		servedItems.push(items.length);
		return Response.json({ items, total: watchlist.length });
	}
	return Response.json({ items: [] });
}

function Controls() {
	const first = useListActions({ mediaType: "movie", mediaId: "1" });
	const added = useListActions({ mediaType: "movie", mediaId: "99" });
	return (
		<>
			<button type="button" onClick={() => first.removeFromList("watchlist")}>
				Remove first
			</button>
			<button type="button" onClick={() => added.addToList("watchlist")}>
				Add
			</button>
		</>
	);
}

function renderOverview() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: 60_000, retry: false } },
	});
	vi.spyOn(Route, "useParams").mockReturnValue({ handle: "owner.test" });
	const Page = Route.options.component;
	if (!Page) throw new Error("Expected Overview page");
	render(
		<QueryClientProvider client={queryClient}>
			<Page />
			<Controls />
		</QueryClientProvider>,
	);
	return queryClient;
}

const posters = () =>
	screen.queryAllByTestId("poster").map((poster) => poster.textContent);
const showsPosters = (...expected: string[]) =>
	waitFor(() => expect(posters()).toEqual(expected));

beforeEach(() => {
	viewer.did = did;
	watchlist = ["1", "2", "3", "4", "5", "6"];
	watched = new Set();
	isPrivate = false;
	servedItems = [];
	client.setConfig({ baseUrl: "http://127.0.0.1:3391", fetch: api });
});
afterEach(() => {
	cleanup();
	client.setConfig(config);
});

it.each([
	["owner", did],
	["visitor", "did:plc:visitor"],
])("downloads only the four posters it shows to the %s", async (_, viewerDid) => {
	viewer.did = viewerDid;
	renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	expect(servedItems).toEqual([4]);
});

it("moves the fifth item up after a List remove", async () => {
	renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	fireEvent.click(screen.getByText("Remove first"));
	await showsPosters("Movie 2 x0", "Movie 3 x0", "Movie 4 x0", "Movie 5 x0");
	expect(Math.max(...servedItems)).toBe(4);
});

it("shows an item added to a List shorter than the preview", async () => {
	watchlist = ["1", "2"];
	renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0");
	fireEvent.click(screen.getByText("Add"));
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 99 x0");
});

it("refreshes on the path-only invalidation a reorder sends", async () => {
	const queryClient = renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	watchlist = ["6", "5", "4", "3", "2", "1"];
	void queryClient.invalidateQueries({
		queryKey: listsControllerGetPublicUserListQueryKey({
			path: { userDid: did, slug: "watchlist" },
		}),
	});
	await showsPosters("Movie 6 x0", "Movie 5 x0", "Movie 4 x0", "Movie 3 x0");
});

it("updates the Watch count after a Watch", async () => {
	const queryClient = renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	watched.add("2");
	void invalidateWatchActivityQueries(queryClient);
	await showsPosters("Movie 1 x0", "Movie 2 x1", "Movie 3 x0", "Movie 4 x0");
});

it.each([
	["empty", [], false],
	["private", ["1"], true],
])("requests no items for an %s List", async (_, items, hidden) => {
	watchlist = items;
	isPrivate = hidden;
	const queryClient = renderOverview();
	await screen.findByText("No reviews yet.");
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(screen.getByText("Nothing on watchlist")).toBeTruthy();
	expect(servedItems).toEqual([]);
});
