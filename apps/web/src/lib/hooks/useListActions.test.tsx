import {
	client,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetUserListsQueryKey,
} from "@opnshelf/api";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { posthog } from "#/integrations/posthog/provider";
import { useListActions } from "./useListActions";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:plc:one" }, isAuthenticated: true }),
}));

const config = client.getConfig();
afterEach(() => {
	cleanup();
	client.setConfig(config);
});

// Signing out empties the cache, and the memberships key does not name a User.
it.each([
	["restores the memberships", "stays"],
	["leaves the next User's memberships alone", "signs out"],
	["leaves memberships read since alone", "changes in another tab"],
])("after a failed add, %s when the User %s", async (_result, user) => {
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const nextUsers = [{ listId: "l9", mediaType: "movie", mediaId: "9" }];
	let fail!: () => void;
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: () =>
			new Promise((resolve) => {
				fail = () => resolve(new Response("{}", { status: 500 }));
			}),
	});
	const queryClient = new QueryClient();
	const key = listsControllerGetListMembershipsQueryKey();
	queryClient.setQueryData<unknown>(key, before);
	queryClient.setQueryData<unknown>(listsControllerGetUserListsQueryKey(), [
		{ id: "l1", slug: "watchlist", name: "Watchlist" },
	]);
	const { result } = renderHook(
		() => useListActions({ mediaType: "movie", mediaId: "42" }),
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(queryClient.getQueryData(key)).toHaveLength(2));
	await waitFor(() => expect(fail).toBeDefined());
	if (user === "signs out") queryClient.clear();
	if (user !== "stays") queryClient.setQueryData<unknown>(key, nextUsers);
	act(() => fail());
	await waitFor(() => expect(result.current.isPending).toBe(false));
	expect(queryClient.getQueryData(key)).toEqual(
		user === "stays" ? before : nextUsers,
	);
});

// Signing out can land at any point after the press. The clients' shared
// mutation callbacks add steps of their own before the optimistic change.
it.each(
	Array.from({ length: 12 }, (_, steps) => steps),
)("leaves the next User's memberships alone when signing out %i steps after an add", async (steps) => {
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const nextUsers = [{ listId: "l9", mediaType: "movie", mediaId: "9" }];
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: async () => new Response("{}", { status: 500 }),
	});
	const queryClient = new QueryClient({
		mutationCache: new MutationCache({ onMutate: () => {} }),
	});
	const key = listsControllerGetListMembershipsQueryKey();
	const lists = listsControllerGetUserListsQueryKey();
	const watchlist = [{ id: "l1", slug: "watchlist", name: "Watchlist" }];
	queryClient.setQueryData<unknown>(key, before);
	queryClient.setQueryData<unknown>(lists, watchlist);
	const seen: unknown[] = [];
	const signOut = async () => {
		for (let step = 0; step < steps; step += 1) await null;
		queryClient.clear();
		queryClient.setQueryData<unknown>(key, nextUsers);
		queryClient.setQueryData<unknown>(lists, watchlist);
		queryClient
			.getQueryCache()
			.subscribe(() => seen.push(queryClient.getQueryData(key)));
	};
	const { result } = renderHook(
		() => useListActions({ mediaType: "movie", mediaId: "42" }),
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	await act(async () => {
		result.current.toggleWatchlist(false);
		await signOut();
	});
	await waitFor(() => expect(result.current.isPending).toBe(false));
	expect(queryClient.getQueryData(key)).toEqual(nextUsers);
	for (const memberships of seen) expect(memberships).toEqual(nextUsers);
});

it("leaves memberships alone that arrive while an add cancels the read", async () => {
	const nextUsers = [{ listId: "l9", mediaType: "movie", mediaId: "9" }];
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: async () => new Response("{}", { status: 500 }),
	});
	const queryClient = new QueryClient();
	const key = listsControllerGetListMembershipsQueryKey();
	queryClient.setQueryData<unknown>(key, []);
	queryClient.setQueryData<unknown>(listsControllerGetUserListsQueryKey(), [
		{ id: "l1", slug: "watchlist", name: "Watchlist" },
	]);
	const seen: unknown[] = [];
	// Another tab changed the User, so nothing here was cleared.
	vi.spyOn(queryClient, "cancelQueries").mockImplementationOnce(async () => {
		queryClient.setQueryData<unknown>(key, nextUsers);
		queryClient
			.getQueryCache()
			.subscribe(() => seen.push(queryClient.getQueryData(key)));
	});
	const { result } = renderHook(
		() => useListActions({ mediaType: "movie", mediaId: "42" }),
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(seen.length).toBeGreaterThan(0));
	await waitFor(() => expect(result.current.isPending).toBe(false));
	for (const memberships of seen) expect(memberships).toEqual(nextUsers);
});

/** The hook against a network where each List's write waits for an answer. */
function renderHeld(queryClient: QueryClient) {
	const answer: Record<string, (status: number) => void> = {};
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: (request) =>
			new Promise((resolve) => {
				const slug =
					new URL((request as Request).url).pathname.split("/")[2] ?? "";
				answer[slug] = (status) => resolve(new Response("{}", { status }));
			}),
	});
	const { result } = renderHook(
		() => useListActions({ mediaType: "movie", mediaId: "42" }),
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={queryClient}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	return { result, answer };
}

// Two Lists changed right after each other, before either has been answered.
it("undoes only the add that failed when two overlap", async () => {
	const queryClient = new QueryClient();
	// First, because it sets the API address that query keys contain.
	const { result, answer } = renderHeld(queryClient);
	const key = listsControllerGetListMembershipsQueryKey();
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	queryClient.setQueryData<unknown>(key, before);
	queryClient.setQueryData<unknown>(listsControllerGetUserListsQueryKey(), [
		{ id: "l1", slug: "watchlist", name: "Watchlist" },
		{ id: "l2", slug: "favorites", name: "Favorites" },
	]);
	const shown = () =>
		queryClient
			.getQueryData<{ listIds: string[]; mediaId: string }[]>(key as never)
			?.find((row) => row.mediaId === "42")?.listIds;
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(shown()).toEqual(["l1"]));
	act(() => result.current.toggleFavorites(false));
	await waitFor(() => expect(Object.keys(answer)).toHaveLength(2));
	expect(shown()).toEqual(["l1", "l2"]);
	act(() => answer.watchlist(500));
	await waitFor(() => expect(shown()).toEqual(["l2"]));
	act(() => answer.favorites(500));
	await waitFor(() => expect(queryClient.getQueryData(key)).toEqual(before));
});

it.each([
	["works", 200],
	["fails", 500],
])("says nothing about an add that %s after signing out", async (_outcome, status) => {
	const queryClient = new QueryClient();
	const { result, answer } = renderHeld(queryClient);
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(answer.watchlist).toBeDefined());
	vi.clearAllMocks();
	queryClient.clear();
	act(() => answer.watchlist(status));
	await waitFor(() => expect(result.current.isPending).toBe(false));
	expect(toast.success).not.toHaveBeenCalled();
	expect(toast.error).not.toHaveBeenCalled();
	expect(posthog.capture).not.toHaveBeenCalled();
});
