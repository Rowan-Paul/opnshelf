import { listsControllerGetListQueryKey } from "@opnshelf/api";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { FakeListApi, json, testQueryClient } from "@/test/fake-list-api";
import { type ListSort, useList } from "./use-lists";

vi.mock("@/components/ui/toast", () => ({ useToast: () => ({}) }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("expo-haptics", () => ({}));

let api: FakeListApi;
const fullReads = () => api.requests.filter((r) => r === "full").length;

let client: QueryClient;
let view: ReactTestRenderer;
let state: ReturnType<typeof useList>;
let props: { loadAll: boolean; sort: ListSort };
/** Item count of every render, to catch rows that vanish for one frame. */
let counts: number[];

function Probe({ loadAll, sort }: typeof props) {
	state = useList("mine", sort, loadAll);
	counts.push(state.items.length);
	return null;
}
const tree = () => (
	<QueryClientProvider client={client}>
		<Probe {...props} />
	</QueryClientProvider>
);
const set = (next: Partial<typeof props>) => {
	Object.assign(props, next);
	return act(async () => view.update(tree()));
};
const until = (check: () => void) =>
	act(async () => {
		await vi.waitFor(check, { timeout: 4000 });
	});
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const invalidate = () =>
	act(async () => {
		void client.invalidateQueries({
			queryKey: listsControllerGetListQueryKey({ path: { slug: "mine" } }),
		});
	});
const shown = () => state.items.map((item) => item.id);

async function open(count: number) {
	api = new FakeListApi(count);
	counts = [];
	props = { loadAll: false, sort: "position" };
	client = testQueryClient();
	await act(async () => {
		view = create(tree());
	});
	await until(() => expect(state.isLoading).toBe(false));
}

afterEach(() => {
	act(() => view.unmount());
	client.clear();
	vi.unstubAllGlobals();
});

it("scrolls page by page and loads the rest in one request", async () => {
	await open(300);
	await act(async () => state.loadNextPage());
	await until(() => expect(state.items).toHaveLength(60));
	expect(api.requests).toEqual(["page 1", "page 2"]);

	await set({ loadAll: true });
	expect(shown()).toEqual(api.ids.slice(0, 60));
	expect(state.isLoadingAll).toBe(true);
	await act(async () => state.loadNextPage());
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(api.ids);
	expect(api.requests).toEqual(["page 1", "page 2", "full"]);

	// Leaving search keeps every row; searching again costs nothing.
	await set({ loadAll: false });
	expect(shown()).toEqual(api.ids);
	await set({ loadAll: true });
	await settle();
	expect(api.requests).toHaveLength(3);
});

it("fetches the page, not the whole List, when one page is left", async () => {
	await open(60);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(api.ids);
	expect(api.requests).toEqual(["page 1", "page 2"]);
});

it("asks for nothing more when the first page is the whole List", async () => {
	await open(30);
	await set({ loadAll: true });
	expect(state.allLoaded).toBe(true);
	expect(state.isLoadingAll).toBe(false);
	expect(api.requests).toEqual(["page 1"]);
});

it.each([
	["search stays open", true],
	["search was cleared meanwhile", false],
])("keeps a change saved during the full load when %s", async (_, stay) => {
	await open(300);
	const release = api.hold("full", "now");
	await set({ loadAll: true });
	await until(() => expect(fullReads()).toBe(1));
	await set({ loadAll: stay });
	api.ids = ["added", ...api.ids];
	await invalidate();
	release();
	await until(() => expect(state.allLoaded).toBe(true));
	await settle();
	expect(shown()).toEqual(api.ids);
	expect(fullReads()).toBe(2);
});

it("refreshes the pages and the whole List after a change", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	await set({ loadAll: false });
	api.requests = [];
	counts = [];
	api.ids = api.ids.slice(1);
	await invalidate();
	await until(() => expect(shown()).toEqual(api.ids));
	expect(state.list?.total).toBe(299);
	expect(api.requests.sort()).toEqual(["full", "page 1"]);
	expect(Math.min(...counts)).toBe(299);
});

it("stops on 429 instead of asking again, and Retry loads the List", async () => {
	await open(300);
	api.intercept = async () => json({ statusCode: 429 }, 429);
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	await settle();
	expect(api.requests).toEqual(["page 1", "full"]);
	expect(shown()).toEqual(api.ids.slice(0, 30));
	expect(state).toMatchObject({ isError: true, isLoadingAll: false });

	api.intercept = async () => undefined;
	await act(async () => state.refetch());
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(api.ids);
	expect(state.isError).toBe(false);
});

it("stops on 429 for the last page too", async () => {
	await open(60);
	api.intercept = async () => json({ statusCode: 429 }, 429);
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	await settle();
	expect(api.requests).toEqual(["page 1", "page 2"]);
});

it("reports a failed refresh of the whole List and keeps its rows", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	api.intercept = async (name) => (name === "full" ? json({}, 429) : undefined);
	api.ids = api.ids.slice(1);
	await invalidate();
	await until(() => expect(state.isError).toBe(true));
	expect(state.items).toHaveLength(300);

	api.intercept = async () => undefined;
	await act(async () => state.refetch());
	await until(() => expect(shown()).toEqual(api.ids));
	expect(state.isError).toBe(false);
});

it("falls back to pages when the full response keeps dropping", async () => {
	await open(120);
	api.intercept = async (name) => {
		if (name === "full") throw new TypeError("Network request failed");
		return undefined;
	};
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(api.ids);
	expect(state.isError).toBe(false);
	expect(api.requests).toEqual([
		"page 1",
		"full",
		"full",
		"page 2",
		"page 3",
		"page 4",
	]);
});

it("stops after a bounded number of tries when offline", async () => {
	await open(300);
	api.intercept = async () => {
		throw new TypeError("Network request failed");
	};
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	const tried = api.requests.length;
	await settle();
	expect(api.requests).toHaveLength(tried);
	// The first page, two full reads, one page with its three retries.
	expect(tried).toBe(7);
	expect(shown()).toEqual(api.ids.slice(0, 30));
});

it("loads the whole List again for a new sort order", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	api.requests = [];
	await set({ sort: "title" });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(api.ids);
	expect(api.requests).toEqual(["page 1", "full"]);
});
