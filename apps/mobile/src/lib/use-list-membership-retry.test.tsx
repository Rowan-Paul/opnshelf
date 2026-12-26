import {
	type ListWithItemsDto,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetListQueryKey,
} from "@opnshelf/api";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { createReportingMutationCache } from "./report-mutation-failure";
import {
	useAddListItem,
	useListMembership,
	useRemoveListItem,
} from "./use-lists";

const state = vi.hoisted(() => ({
	add: vi.fn(),
	accept: vi.fn(),
	cancel: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	show: vi.fn(),
	read: vi.fn(async (): Promise<unknown[]> => []),
	captureException: vi.fn(),
}));

vi.mock("react-native", () => ({
	AppState: {
		currentState: "active",
		addEventListener: () => ({ remove: () => {} }),
	},
}));
vi.mock("expo-haptics", () => ({
	ImpactFeedbackStyle: { Light: "light" },
	impactAsync: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:test" } }),
}));
vi.mock("@/lib/posthog", () => ({
	posthog: { capture: vi.fn(), captureException: state.captureException },
	getCurrentPathname: () => "/",
	release: null,
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({
		error: state.error,
		success: state.success,
		show: state.show,
	}),
}));
vi.mock("@opnshelf/api", async (importOriginal) => {
	const api = await importOriginal<typeof import("@opnshelf/api")>();
	return {
		...api,
		listsControllerAddItemToListMutation: () => ({ mutationFn: state.add }),
		listsControllerRemoveItemFromListMutation: () => ({
			mutationFn: state.add,
		}),
		listsControllerGetListMembershipsOptions: () => ({
			queryKey: api.listsControllerGetListMembershipsQueryKey(),
			queryFn: state.read,
		}),
		listsControllerGetUserListsOptions: () => ({
			queryKey: ["lists"],
			queryFn: async () => [],
		}),
		useListAddRetry: () => ({
			rows: [],
			accept: state.accept,
			cancel: state.cancel,
		}),
	};
});

it("requires opt-in and exposes cancellation on mobile without saying the item was added", async () => {
	const token = "b9c5406e-a96e-4074-bf05-c07d7cafbd82";
	state.add.mockRejectedValueOnce({
		statusCode: 429,
		code: "PDS_WRITE_RATE_LIMITED",
		retryOffer: { token, notBefore: "2026-12-06T20:30:00Z" },
	});
	state.accept.mockResolvedValueOnce({ notBefore: "2026-12-06T20:30:00Z" });
	state.cancel.mockResolvedValueOnce(undefined);
	let hook!: ReturnType<typeof useListMembership>;
	let renderer!: ReactTestRenderer;
	const client = new QueryClient();
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	try {
		await act(async () => {
			hook.toggle("watchlist", false);
		});
		await vi.waitFor(() =>
			expect(state.error).toHaveBeenCalledWith(
				"Repository write limit reached",
				expect.objectContaining({
					action: expect.objectContaining({ label: "Try later" }),
				}),
			),
		);
		expect(state.add).toHaveBeenCalledWith(
			expect.objectContaining({
				path: { slug: "watchlist" },
				body: expect.objectContaining({
					offerRetry: true,
					mediaType: "movie",
					mediaId: "42",
				}),
			}),
			expect.anything(),
		);
		expect(state.accept).not.toHaveBeenCalled();
		await act(async () => {
			state.error.mock.calls[0]?.[1].action.onPress();
		});
		await vi.waitFor(() =>
			expect(state.show).toHaveBeenCalledWith(
				"Add queued. It is not saved yet.",
				"success",
				expect.objectContaining({
					action: expect.objectContaining({ label: "Cancel" }),
				}),
			),
		);
		expect(state.success).not.toHaveBeenCalledWith("Added to list");
		await act(async () => {
			state.show.mock.calls[0]?.[2].action.onPress();
		});
		expect(state.cancel).toHaveBeenCalledWith({
			path: { slug: "watchlist" },
			body: { mediaType: "movie", mediaId: "42", token },
		});
		expect(state.add).toHaveBeenCalledOnce();
	} finally {
		await act(async () => {
			renderer.unmount();
		});
		client.clear();
	}
});

it("refreshes the owner's List when membership changes on another screen", async () => {
	state.add.mockResolvedValueOnce({ success: true });
	let hook!: ReturnType<typeof useListMembership>;
	let renderer!: ReactTestRenderer;
	const client = new QueryClient();
	const listKey = listsControllerGetListQueryKey({
		path: { slug: "watchlist" },
		query: { sort: "position" },
	});
	client.setQueryData(listKey, {} as ListWithItemsDto);
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	await act(async () => hook.toggle("watchlist", false));
	await vi.waitFor(() =>
		expect(client.getQueryState(listKey)?.isInvalidated).toBe(true),
	);
	await act(async () => renderer.unmount());
	client.clear();
});

// Signing out empties the cache, and the memberships key does not name a User.
it.each([
	["restores the memberships", "stays"],
	["leaves the next User's memberships alone", "signs out"],
	["leaves memberships read since alone", "changes in another tab"],
])("after a failed add, %s when the User %s", async (_result, user) => {
	const list = { id: "l1", slug: "watchlist", name: "Watchlist" };
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const nextUsers = [{ listId: "l9", mediaType: "movie", mediaId: "9" }];
	let fail!: (error: Error) => void;
	state.add.mockReturnValueOnce(
		new Promise((_resolve, reject) => {
			fail = reject;
		}),
	);
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: 60_000 } },
	});
	client.setQueryData(["lists"], [list]);
	const key = listsControllerGetListMembershipsQueryKey();
	client.setQueryData<unknown>(key, before);
	let hook!: ReturnType<typeof useListMembership>;
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	let renderer!: ReactTestRenderer;
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	await act(async () => hook.toggle("watchlist", false));
	expect(client.getQueryData(key)).toHaveLength(2);
	// Held, so what shows is the restore and not the read that follows it.
	state.read.mockReturnValueOnce(new Promise(() => {}));
	if (user === "signs out") client.clear();
	if (user !== "stays") client.setQueryData<unknown>(key, nextUsers);
	await act(async () => fail(new Error("Network")));
	expect(client.getQueryData(key)).toEqual(
		user === "stays" ? before : nextUsers,
	);
	await act(async () => renderer.unmount());
	client.clear();
});

// Signing out can land at any point after the press. The clients' shared
// mutation callbacks add steps of their own before the optimistic change.
it.each(
	Array.from({ length: 12 }, (_, steps) => steps),
)("leaves the next User's memberships alone when signing out %i steps after an add", async (steps) => {
	const list = { id: "l1", slug: "watchlist", name: "Watchlist" };
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const nextUsers = [{ listId: "l9", mediaType: "movie", mediaId: "9" }];
	state.add.mockRejectedValueOnce(new Error("Network"));
	const client = new QueryClient({
		mutationCache: new MutationCache({ onMutate: () => {} }),
		defaultOptions: { queries: { staleTime: 60_000 } },
	});
	client.setQueryData(["lists"], [list]);
	const key = listsControllerGetListMembershipsQueryKey();
	client.setQueryData<unknown>(key, before);
	const seen: unknown[] = [];
	const signOut = async () => {
		for (let step = 0; step < steps; step += 1) await null;
		client.clear();
		client.setQueryData<unknown>(key, nextUsers);
		client.getQueryCache().subscribe(() => seen.push(client.getQueryData(key)));
	};
	let hook!: ReturnType<typeof useListMembership>;
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	let renderer!: ReactTestRenderer;
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	state.add.mockClear();
	await act(async () => {
		hook.toggle("watchlist", false);
		await signOut();
	});
	await vi.waitFor(() => expect(state.add).toHaveBeenCalled());
	await act(() => new Promise((done) => setTimeout(done)));
	expect(client.getQueryData(key)).toEqual(nextUsers);
	for (const memberships of seen) expect(memberships).toEqual(nextUsers);
	await act(async () => renderer.unmount());
	client.clear();
});

// Two Lists changed before either has been answered.
it.each([
	["right after each other", false],
	["in the same step", true],
])("undoes only the add that failed when two overlap, %s", async (_when, together) => {
	const lists = [
		{ id: "l1", slug: "watchlist", name: "Watchlist" },
		{ id: "l2", slug: "favorites", name: "Favorites" },
	];
	const before = [{ listId: "l1", mediaType: "movie", mediaId: "7" }];
	const fail: Record<string, () => void> = {};
	state.add.mockImplementation(
		({ path }: { path: { slug: string } }) =>
			new Promise((_resolve, reject) => {
				fail[path.slug] = () => reject(new Error("Network"));
			}),
	);
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: 60_000 } },
	});
	client.setQueryData(["lists"], lists);
	const key = listsControllerGetListMembershipsQueryKey();
	client.setQueryData<unknown>(key, before);
	const shown = () =>
		client
			.getQueryData<{ listIds: string[]; mediaId: string }[]>(key)
			?.find((row) => row.mediaId === "42")?.listIds;
	let hook!: ReturnType<typeof useListMembership>;
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	let renderer!: ReactTestRenderer;
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	state.read.mockReset().mockResolvedValue(before);
	await act(async () => {
		hook.toggle("watchlist", false);
		if (together) hook.toggle("favorites", false);
	});
	if (!together) await act(async () => hook.toggle("favorites", false));
	expect(shown()).toEqual(["l1", "l2"]);
	await act(async () => fail.watchlist());
	// A read now would not have Favorites in it yet.
	await act(() => new Promise((done) => setTimeout(done, 20)));
	expect(state.read).not.toHaveBeenCalled();
	expect(shown()).toEqual(["l2"]);
	await act(async () => fail.favorites());
	expect(client.getQueryData(key)).toEqual(before);
	await vi.waitFor(() => expect(state.read).toHaveBeenCalledOnce());
	await act(async () => renderer.unmount());
	client.clear();
});

it.each([
	"works",
	"fails",
])("says nothing about an add that %s after signing out", async (outcome) => {
	let settle!: () => void;
	state.add.mockImplementation(
		() =>
			new Promise((resolve, reject) => {
				settle = () =>
					outcome === "works" ? resolve({}) : reject(new Error("Network"));
			}),
	);
	const client = new QueryClient({
		mutationCache: createReportingMutationCache(),
	});
	let hook!: ReturnType<typeof useListMembership>;
	function Fixture() {
		hook = useListMembership({ mediaType: "movie", mediaId: "42" });
		return null;
	}
	let renderer!: ReactTestRenderer;
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	state.success.mockClear();
	state.error.mockClear();
	await act(async () => hook.toggle("watchlist", false));
	client.clear();
	state.captureException.mockClear();
	const invalidate = vi.spyOn(client, "invalidateQueries");
	await act(async () => settle());
	expect(invalidate).not.toHaveBeenCalled();
	expect(state.captureException).not.toHaveBeenCalled();
	expect(state.success).not.toHaveBeenCalled();
	expect(state.error).not.toHaveBeenCalled();
	await act(async () => renderer.unmount());
	client.clear();
});

it.each([
	["add", "works", "signs out"],
	["add", "fails", "signs out"],
	["remove", "works", "signs out"],
	["remove", "fails", "signs out"],
	["add", "works", "stays"],
	["remove", "fails", "stays"],
])("a List screen's %s that %s says something only when the User %s", async (action, outcome, user) => {
	let settle!: () => void;
	state.add.mockImplementation(
		() =>
			new Promise((resolve, reject) => {
				settle = () =>
					outcome === "works" ? resolve({}) : reject(new Error("Network"));
			}),
	);
	const client = new QueryClient();
	let press!: () => void;
	function Fixture() {
		const add = useAddListItem("heist");
		const remove = useRemoveListItem("heist");
		press = () =>
			action === "add"
				? add.mutate({
						path: { slug: "heist" },
						body: { mediaType: "movie", mediaId: "42" },
					})
				: remove.mutate({
						path: { slug: "heist", mediaType: "movie", mediaId: "42" },
					});
		return null;
	}
	let renderer!: ReactTestRenderer;
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={client}>
				<Fixture />
			</QueryClientProvider>,
		);
	});
	await act(async () => press());
	state.success.mockClear();
	state.error.mockClear();
	if (user === "signs out") client.clear();
	const invalidate = vi.spyOn(client, "invalidateQueries");
	await act(async () => settle());
	const stays = user === "stays";
	const works = outcome === "works";
	expect(state.success).toHaveBeenCalledTimes(stays && works ? 1 : 0);
	expect(state.error).toHaveBeenCalledTimes(stays && !works ? 1 : 0);
	expect(invalidate.mock.calls.length > 0).toBe(stays && works);
	await act(async () => renderer.unmount());
	client.clear();
});
