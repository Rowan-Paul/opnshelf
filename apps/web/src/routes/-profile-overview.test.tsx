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
	Link: ({
		children,
		params,
	}: {
		children: ReactNode;
		params?: { listSlug?: string };
	}) => <span data-list-link={params?.listSlug}>{children}</span>,
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: viewer.did } }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("#/components/ActionableMediaCard", () => ({
	default: ({
		title,
		watchCount,
		interactive,
	}: {
		title: string;
		watchCount?: number;
		interactive?: boolean;
	}) => (
		<div
			data-testid={title.startsWith("Favorite") ? "favorite" : "poster"}
			data-interactive={interactive}
		>{`${title} x${watchCount}`}</div>
	),
}));

import { Route } from "./profile.$handle/index";

const config = client.getConfig();
/** The Watchlist as the API holds it: media ids in List order. */
let watchlist: string[];
const favorites = ["11", "12", "13", "14", "15"];
let watched: Set<string>;
let isPrivate: boolean;
let servedItems: Record<string, number[]>;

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
	if (path.includes("achievements")) return new Response(null, { status: 404 });
	if (path.startsWith("/users/") && path.includes("owner.test")) {
		return Response.json({ did, handle: "owner.test", watchesPublic: true });
	}
	if (path === `/lists/user/${did}`) {
		return Response.json(
			[
				{ slug: "watchlist", itemCount: watchlist.length },
				{ slug: "favorites", itemCount: favorites.length },
			].filter((list) => !(isPrivate && list.slug === "watchlist")),
		);
	}
	const slug = path.split(`/lists/user/${did}/`)[1];
	if (slug) {
		const list = slug === "favorites" ? favorites : watchlist;
		const name = slug === "favorites" ? "Favorite" : "Movie";
		const pageSize = Number(searchParams.get("pageSize")) || list.length;
		const items = list.slice(0, pageSize).map((id) => ({
			id,
			mediaId: id,
			mediaType: "movie",
			media: { title: `${name} ${id}` },
			watchCount: watched.has(id) ? 1 : 0,
		}));
		servedItems[slug] = [...(servedItems[slug] ?? []), items.length];
		return Response.json({ items, total: list.length });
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
	vi.spyOn(Route, "useSearch").mockReturnValue({});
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
	servedItems = {};
	client.setConfig({ baseUrl: "http://127.0.0.1:3391", fetch: api });
});
afterEach(() => {
	cleanup();
	client.setConfig(config);
});

const listLinks = () =>
	[...document.querySelectorAll<HTMLElement>("[data-list-link]")].map(
		(link) => link.dataset.listLink,
	);

it.each([
	["owner", did, "true"],
	["visitor", "did:plc:visitor", "false"],
])("downloads only the four posters per List it shows to the %s", async (_, viewerDid, interactive) => {
	viewer.did = viewerDid;
	renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	const favoritePosters = await screen.findAllByTestId("favorite");
	expect(favoritePosters).toHaveLength(4);
	expect(servedItems).toEqual({ watchlist: [4], favorites: [4] });
	for (const poster of [
		...favoritePosters,
		...screen.getAllByTestId("poster"),
	]) {
		expect(poster.dataset.interactive).toBe(interactive);
	}
	expect(listLinks()).toEqual(["watchlist", "favorites"]);
});

it("moves the fifth item up after a List remove", async () => {
	renderOverview();
	await showsPosters("Movie 1 x0", "Movie 2 x0", "Movie 3 x0", "Movie 4 x0");
	fireEvent.click(screen.getByText("Remove first"));
	await showsPosters("Movie 2 x0", "Movie 3 x0", "Movie 4 x0", "Movie 5 x0");
	expect(Math.max(...servedItems.watchlist)).toBe(4);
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
	["an empty List to its owner", did, [], false, ["watchlist", "favorites"]],
	[
		"a private List to a visitor",
		"did:plc:visitor",
		["1"],
		true,
		["favorites"],
	],
])("requests no items for %s", async (_, viewerDid, items, hidden, links) => {
	viewer.did = viewerDid;
	watchlist = items;
	isPrivate = hidden;
	const queryClient = renderOverview();
	await screen.findAllByTestId("favorite");
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(screen.getByText("Nothing on watchlist")).toBeTruthy();
	expect(servedItems.watchlist).toBeUndefined();
	expect(listLinks()).toEqual(links);
});
