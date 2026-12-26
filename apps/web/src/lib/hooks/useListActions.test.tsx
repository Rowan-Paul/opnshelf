import {
	client,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetUserListsQueryKey,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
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
	["the same User", false],
	["the next User", true],
])("after a failed add, restores the memberships of %s only", async (_who, signsOut) => {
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
	if (signsOut) {
		queryClient.clear();
		queryClient.setQueryData<unknown>(key, nextUsers);
	}
	act(() => fail());
	await waitFor(() => expect(result.current.isPending).toBe(false));
	expect(queryClient.getQueryData(key)).toEqual(signsOut ? nextUsers : before);
});
