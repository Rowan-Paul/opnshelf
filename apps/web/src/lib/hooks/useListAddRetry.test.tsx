import {
	client,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetPublicUserListQueryKey,
	listsControllerGetPublicUserListsQueryKey,
	listsControllerListPendingAddsQueryKey,
	useListAddRetry,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const config = client.getConfig();
const userDid = "did:plc:owner";
const row = {
	slug: "watchlist",
	mediaType: "movie",
	mediaId: "128",
	token: "b9c5406e-a96e-4074-bf05-c07d7cafbd82",
	status: "unconfirmed",
	notBefore: "2026-12-06T20:30:00Z",
};

afterEach(() => {
	cleanup();
	client.setConfig(config);
});

function fixture(initiallyObserve: boolean) {
	const api = vi
		.fn<typeof fetch>()
		.mockImplementation(async (request) =>
			Response.json(
				!(request instanceof Request) || request.method === "GET"
					? []
					: { notBefore: row.notBefore },
			),
		);
	client.setConfig({ baseUrl: "http://127.0.0.1:3391", fetch: api });
	const pendingKey = [...listsControllerListPendingAddsQueryKey(), userDid];
	const membership = listsControllerGetListMembershipsQueryKey();
	const summary = listsControllerGetPublicUserListsQueryKey({
		path: { userDid },
	});
	const details = (did: string, slug: string) =>
		listsControllerGetPublicUserListQueryKey({ path: { userDid: did, slug } });
	const target = details(userDid, row.slug);
	const otherList = details(userDid, "other");
	const otherUser = details("did:plc:other", row.slug);
	const queryClient = new QueryClient();
	const freshen = () => {
		for (const key of [membership, summary, target, otherList, otherUser])
			queryClient.setQueryData(key, []);
	};
	freshen();
	const invalid = (key: typeof summary | typeof target | typeof membership) =>
		queryClient.getQueryState(key)?.isInvalidated;
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
	const hook = renderHook(({ observe }) => useListAddRetry(userDid, observe), {
		wrapper,
		initialProps: { observe: initiallyObserve },
	});
	return {
		hook,
		api,
		queryClient,
		pendingKey,
		membership,
		summary,
		target,
		otherList,
		otherUser,
		freshen,
		invalid,
	};
}

it("reconciles an accepted retry that disappears before its first observation", async () => {
	const f = fixture(false);
	await act(async () => {
		await f.hook.result.current.accept({
			path: { slug: row.slug },
			body: { mediaType: "movie", mediaId: row.mediaId, token: row.token },
		});
	});
	expect(f.invalid(f.membership)).toBe(true);
	expect(f.invalid(f.target)).toBe(true);
	expect(f.api).toHaveBeenCalledTimes(1);
	f.freshen();
	f.hook.rerender({ observe: true });
	await waitFor(() => {
		expect(f.invalid(f.membership)).toBe(true);
		expect(f.invalid(f.summary)).toBe(true);
		expect(f.invalid(f.target)).toBe(true);
	});
	expect(f.invalid(f.otherUser)).toBe(false);
});

it("refreshes the affected public List when an unconfirmed row disappears", async () => {
	const f = fixture(false);
	f.api.mockResolvedValueOnce(Response.json([row]));
	f.hook.rerender({ observe: true });
	await waitFor(() => {
		expect(f.hook.result.current.rows).toEqual([row]);
		expect(f.invalid(f.target)).toBe(true);
	});
	f.freshen();
	await act(async () => {
		await f.queryClient.invalidateQueries({ queryKey: f.pendingKey });
	});
	await waitFor(() => {
		expect(f.hook.result.current.rows).toEqual([]);
		expect(f.invalid(f.target)).toBe(true);
		expect(f.invalid(f.summary)).toBe(true);
	});
	expect(f.invalid(f.otherList)).toBe(false);
	expect(f.invalid(f.otherUser)).toBe(false);
});
