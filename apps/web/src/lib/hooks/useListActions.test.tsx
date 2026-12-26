import {
	client,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetUserListsQueryKey,
} from "@opnshelf/api";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
	QueryObserver,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { posthog } from "#/integrations/posthog/provider";
import { createReportingMutationCache } from "#/lib/report-mutation-failure";
import { useListActions } from "./useListActions";

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn(), captureException: vi.fn() },
	isPostHogEnabled: true,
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
	const answer: Record<string, (status: number, body?: unknown) => void> = {};
	client.setConfig({
		baseUrl: "https://api.test",
		fetch: (input) =>
			new Promise((resolve, reject) => {
				const request = input as Request;
				request.signal.addEventListener("abort", () =>
					reject(request.signal.reason),
				);
				const steps = new URL(request.url).pathname.split("/");
				const name = steps.at(-1) === "accept" ? "accept" : (steps[2] ?? "");
				answer[name] = (status, body = {}) =>
					resolve(Response.json(body, { status }));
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

/** Two Lists, and memberships on screen that the server reads as `saved`. */
function showMemberships(queryClient: QueryClient) {
	const key = listsControllerGetListMembershipsQueryKey();
	const saved = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const read = vi.fn(async (): Promise<unknown> => saved);
	queryClient.setQueryData<unknown>(key, saved);
	queryClient.setQueryData<unknown>(listsControllerGetUserListsQueryKey(), [
		{ id: "l1", slug: "watchlist", name: "Watchlist" },
		{ id: "l2", slug: "favorites", name: "Favorites" },
	]);
	const stop = new QueryObserver<unknown>(queryClient, {
		queryKey: key,
		queryFn: read,
		staleTime: 60_000,
	}).subscribe(() => {});
	const shown = () =>
		queryClient
			.getQueryData<{ listIds: string[]; mediaId: string }[]>(key as never)
			?.find((row) => row.mediaId === "42")?.listIds;
	return { key, saved, read, shown, stop };
}

const settled = () => act(() => new Promise((done) => setTimeout(done, 20)));

// Two Lists changed before either has been answered.
it.each([
	["right after each other", false],
	["in the same step", true],
])("undoes only the add that failed when two overlap, %s", async (_when, together) => {
	const queryClient = new QueryClient();
	// First, because it sets the API address that query keys contain.
	const { result, answer } = renderHeld(queryClient);
	const lists = showMemberships(queryClient);
	act(() => {
		result.current.toggleWatchlist(false);
		if (together) result.current.toggleFavorites(false);
	});
	if (!together) {
		await waitFor(() => expect(lists.shown()).toEqual(["l1"]));
		act(() => result.current.toggleFavorites(false));
	}
	await waitFor(() => expect(Object.keys(answer)).toHaveLength(2));
	expect(lists.shown()).toEqual(["l1", "l2"]);
	act(() => answer.watchlist(500));
	await waitFor(() => expect(lists.shown()).toEqual(["l2"]));
	// A read now would not have Favorites in it yet.
	await settled();
	expect(lists.read).not.toHaveBeenCalled();
	expect(lists.shown()).toEqual(["l2"]);
	act(() => answer.favorites(500));
	await waitFor(() =>
		expect(queryClient.getQueryData(lists.key)).toEqual(lists.saved),
	);
	await waitFor(() => expect(lists.read).toHaveBeenCalledOnce());
	lists.stop();
});

it("reads memberships again when two overlapping adds are answered together", async () => {
	const queryClient = new QueryClient();
	const { result, answer } = renderHeld(queryClient);
	const lists = showMemberships(queryClient);
	act(() => {
		result.current.toggleWatchlist(false);
		result.current.toggleFavorites(false);
	});
	await waitFor(() => expect(Object.keys(answer)).toHaveLength(2));
	act(() => {
		answer.watchlist(200);
		answer.favorites(200);
	});
	await waitFor(() => expect(lists.read).toHaveBeenCalled());
	lists.stop();
});

it("reads memberships again when one of two overlapping adds never answers", async () => {
	const deadline = new AbortController();
	const timeout = vi
		.spyOn(AbortSignal, "timeout")
		.mockReturnValueOnce(deadline.signal);
	const queryClient = new QueryClient();
	const { result, answer } = renderHeld(queryClient);
	const lists = showMemberships(queryClient);
	act(() => {
		result.current.toggleWatchlist(false);
		result.current.toggleFavorites(false);
	});
	await waitFor(() => expect(Object.keys(answer)).toHaveLength(2));
	act(() => answer.favorites(200));
	await settled();
	expect(lists.read).not.toHaveBeenCalled();
	act(() => deadline.abort());
	await waitFor(() => expect(lists.read).toHaveBeenCalledOnce());
	timeout.mockRestore();
	lists.stop();
});

it("leaves the same memberships alone when signing out while an add cancels the read", async () => {
	const queryClient = new QueryClient();
	const { result } = renderHeld(queryClient);
	const lists = showMemberships(queryClient);
	const userLists = listsControllerGetUserListsQueryKey();
	const summaries = queryClient.getQueryData(userLists);
	vi.spyOn(queryClient, "cancelQueries").mockImplementationOnce(async () => {
		queryClient.clear();
		queryClient.setQueryData<unknown>(lists.key, lists.saved);
		queryClient.setQueryData<unknown>(userLists, summaries);
	});
	act(() => result.current.toggleWatchlist(false));
	await settled();
	expect(queryClient.getQueryData(lists.key)).toEqual(lists.saved);
	lists.stop();
});

it.each([
	["works", 200],
	["fails", 500],
])("says nothing about an add that %s after signing out", async (_outcome, status) => {
	const queryClient = new QueryClient({
		mutationCache: createReportingMutationCache(),
	});
	const { result, answer } = renderHeld(queryClient);
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(answer.watchlist).toBeDefined());
	vi.clearAllMocks();
	queryClient.clear();
	const lists = showMemberships(queryClient);
	act(() => answer.watchlist(status));
	await waitFor(() => expect(result.current.isPending).toBe(false));
	expect(toast.success).not.toHaveBeenCalled();
	expect(toast.error).not.toHaveBeenCalled();
	expect(posthog.capture).not.toHaveBeenCalled();
	expect(posthog.captureException).not.toHaveBeenCalled();
	expect(lists.read).not.toHaveBeenCalled();
	lists.stop();
});

it.each([
	["stays", "before the press"],
	["signs out", "before the press"],
	["signs out", "while it is queued"],
])("Try later, when the User %s %s", async (user, moment) => {
	const queryClient = new QueryClient();
	const { result, answer } = renderHeld(queryClient);
	act(() => result.current.toggleWatchlist(false));
	await waitFor(() => expect(answer.watchlist).toBeDefined());
	vi.clearAllMocks();
	act(() =>
		answer.watchlist(429, {
			statusCode: 429,
			code: "PDS_WRITE_RATE_LIMITED",
			retryOffer: {
				token: "b9c5406e-a96e-4074-bf05-c07d7cafbd82",
				notBefore: "2026-12-06T20:30:00Z",
			},
		}),
	);
	await waitFor(() => expect(toast.error).toHaveBeenCalled());
	const [, options] = vi.mocked(toast.error).mock.calls[0];
	const press = () =>
		act(() =>
			(
				options as unknown as { action: { onClick: () => void } }
			).action.onClick(),
		);
	delete answer.watchlist;
	if (user === "signs out" && moment === "before the press") {
		queryClient.clear();
		press();
		await settled();
		expect(Object.keys(answer)).toHaveLength(0);
		return;
	}
	press();
	await waitFor(() => expect(Object.keys(answer)).toHaveLength(1));
	if (user === "signs out") queryClient.clear();
	act(() => Object.values(answer)[0](200));
	await settled();
	expect(toast).toHaveBeenCalledTimes(user === "stays" ? 1 : 0);
	expect(toast.error).toHaveBeenCalledOnce();
});
