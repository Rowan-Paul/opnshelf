import type { ListWithItemsDto } from "@opnshelf/api";
import {
	configureApiClient,
	listsControllerGetListQueryKey,
	retryTransientFailures,
} from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ListSort, useList } from "./use-lists";

vi.mock("@/components/ui/toast", () => ({ useToast: () => ({}) }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("expo-haptics", () => ({}));

/** A List on a fake server, answering paged and full reads like the API. */
let ids: string[];
let requests: string[];
/** Return a Response or throw to break a request; undefined answers normally. */
let intercept: (url: URL) => Promise<Response | undefined>;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

function answer(url: URL) {
	const page = url.searchParams.get("page");
	const size = page ? Number(url.searchParams.get("pageSize")) : ids.length;
	const at = Number(page ?? 1);
	return json({
		items: ids.slice((at - 1) * size, at * size).map((id) => ({ id })),
		total: ids.length,
		page: at,
		totalPages: Math.ceil(ids.length / size),
		hasNextPage: at * size < ids.length,
	} as ListWithItemsDto);
}

const isFull = (url: URL) => !url.searchParams.has("page");
const fullReads = () => requests.filter((r) => r === "full").length;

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
	ids = Array.from({ length: count }, (_, i) => `item-${i}`);
	await act(async () => {
		view = create(tree());
	});
	await until(() => expect(state.isLoading).toBe(false));
}

beforeEach(() => {
	configureApiClient("http://api.test");
	requests = [];
	counts = [];
	intercept = async () => undefined;
	props = { loadAll: false, sort: "position" };
	client = new QueryClient({
		defaultOptions: {
			queries: {
				retry: retryTransientFailures,
				retryDelay: 1,
				staleTime: 60_000,
			},
		},
	});
	vi.stubGlobal("fetch", async (request: Request) => {
		const url = new URL(request.url);
		requests.push(
			isFull(url) ? "full" : `page ${url.searchParams.get("page")}`,
		);
		const response = (await intercept(url)) ?? answer(url);
		request.signal.throwIfAborted();
		return response;
	});
});
afterEach(() => {
	act(() => view.unmount());
	client.clear();
	vi.unstubAllGlobals();
});

it("scrolls page by page and loads the rest in one request", async () => {
	await open(300);
	await act(async () => state.loadNextPage());
	await until(() => expect(state.items).toHaveLength(60));
	expect(requests).toEqual(["page 1", "page 2"]);

	await set({ loadAll: true });
	expect(shown()).toEqual(ids.slice(0, 60));
	expect(state.isLoadingAll).toBe(true);
	await act(async () => state.loadNextPage());
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(ids);
	expect(requests).toEqual(["page 1", "page 2", "full"]);

	// Leaving search keeps every row; searching again costs nothing.
	await set({ loadAll: false });
	expect(shown()).toEqual(ids);
	await set({ loadAll: true });
	await settle();
	expect(requests).toHaveLength(3);
});

it("fetches the page, not the whole List, when one page is left", async () => {
	await open(60);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(ids);
	expect(requests).toEqual(["page 1", "page 2"]);
});

it("asks for nothing more when the first page is the whole List", async () => {
	await open(30);
	await set({ loadAll: true });
	expect(state.allLoaded).toBe(true);
	expect(state.isLoadingAll).toBe(false);
	expect(requests).toEqual(["page 1"]);
});

it.each([
	["search stays open", true],
	["search was cleared meanwhile", false],
])("keeps a change saved during the full load when %s", async (_, stay) => {
	await open(300);
	let release = () => {};
	intercept = async (url) => {
		if (!isFull(url) || fullReads() > 1) return undefined;
		const before = answer(url);
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		return before;
	};
	await set({ loadAll: true });
	await until(() => expect(fullReads()).toBe(1));
	await set({ loadAll: stay });
	ids = ["added", ...ids];
	await invalidate();
	release();
	await until(() => expect(state.allLoaded).toBe(true));
	await settle();
	expect(shown()).toEqual(ids);
	expect(fullReads()).toBe(2);
});

it("refreshes the pages and the whole List after a change", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	await set({ loadAll: false });
	requests = [];
	counts = [];
	ids = ids.slice(1);
	await invalidate();
	await until(() => expect(shown()).toEqual(ids));
	expect(state.list?.total).toBe(299);
	expect(requests.sort()).toEqual(["full", "page 1"]);
	expect(Math.min(...counts)).toBe(299);
});

it("stops on 429 instead of asking again, and Retry loads the List", async () => {
	await open(300);
	intercept = async () => json({ statusCode: 429 }, 429);
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	await settle();
	expect(requests).toEqual(["page 1", "full"]);
	expect(shown()).toEqual(ids.slice(0, 30));
	expect(state).toMatchObject({ isError: true, isLoadingAll: false });

	intercept = async () => undefined;
	await act(async () => state.refetch());
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(ids);
	expect(state.isError).toBe(false);
});

it("stops on 429 for the last page too", async () => {
	await open(60);
	intercept = async () => json({ statusCode: 429 }, 429);
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	await settle();
	expect(requests).toEqual(["page 1", "page 2"]);
});

it("reports a failed refresh of the whole List and keeps its rows", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	intercept = async (url) => (isFull(url) ? json({}, 429) : undefined);
	ids = ids.slice(1);
	await invalidate();
	await until(() => expect(state.isError).toBe(true));
	expect(state.items).toHaveLength(300);

	intercept = async () => undefined;
	await act(async () => state.refetch());
	await until(() => expect(shown()).toEqual(ids));
	expect(state.isError).toBe(false);
});

it("falls back to pages when the full response keeps dropping", async () => {
	await open(120);
	intercept = async (url) => {
		if (isFull(url)) throw new TypeError("Network request failed");
		return undefined;
	};
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(ids);
	expect(state.isError).toBe(false);
	expect(requests).toEqual([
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
	intercept = async () => {
		throw new TypeError("Network request failed");
	};
	await set({ loadAll: true });
	await until(() => expect(state.loadAllFailed).toBe(true));
	const tried = requests.length;
	await settle();
	expect(requests).toHaveLength(tried);
	// The first page, two full reads, one page with its three retries.
	expect(tried).toBe(7);
	expect(shown()).toEqual(ids.slice(0, 30));
});

it("loads the whole List again for a new sort order", async () => {
	await open(300);
	await set({ loadAll: true });
	await until(() => expect(state.allLoaded).toBe(true));
	requests = [];
	await set({ sort: "title" });
	await until(() => expect(state.allLoaded).toBe(true));
	expect(shown()).toEqual(ids);
	expect(requests).toEqual(["page 1", "full"]);
});
