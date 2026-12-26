import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useShowProgressForShow } from "#/lib/hooks";
import { BatchedCards } from "./BatchedCards";

const mocks = vi.hoisted(() => ({
	requests: [] as {
		showIds: string[];
		answer: (watched: number) => void;
		fail: () => void;
	}[],
	renders: {} as Record<string, number>,
}));

vi.mock("@opnshelf/api", async (importOriginal) => ({
	...(await importOriginal<typeof import("@opnshelf/api")>()),
	showsControllerGetShowProgressOptions: ({
		query,
	}: {
		query: { showIds: string[] };
	}) => ({
		queryKey: ["progress", query.showIds],
		queryFn: () =>
			new Promise((resolve, reject) => {
				mocks.requests.push({
					showIds: query.showIds,
					answer: (episodesWatched) =>
						resolve({
							items: query.showIds.map((showId) => ({
								showId,
								episodesWatched,
							})),
						}),
					fail: () => reject(new Error("offline")),
				});
			}),
	}),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ isAuthenticated: true, user: { did: "did:plc:one" } }),
}));

function Card({ id }: { id: string }) {
	const { data, isError } = useShowProgressForShow(id);
	mocks.renders[id] = (mocks.renders[id] ?? 0) + 1;
	const watched = data?.items.find((item) => item.showId === id);
	return (
		<output data-testid={id}>
			{isError ? "error" : (watched?.episodesWatched ?? "waiting")}
		</output>
	);
}

const items = (count: number) =>
	Array.from({ length: count }, (_, index) => ({ id: `show-${index}` }));
const page = (client: QueryClient, count: number) => (
	<QueryClientProvider client={client}>
		<BatchedCards items={items(count)} getShowId={(item) => item.id}>
			{(item) => <Card id={item.id} />}
		</BatchedCards>
	</QueryClientProvider>
);
const text = (index: number) => screen.getByTestId(`show-${index}`).textContent;
const settle = () => act(() => new Promise((done) => setTimeout(done, 5)));

beforeEach(() => {
	mocks.requests = [];
	mocks.renders = {};
});
afterEach(cleanup);

it("asks for the new batch only, and re-renders only the cards it is for", async () => {
	const client = new QueryClient();
	const view = render(page(client, 60));
	// The API takes 50 shows per request.
	expect(mocks.requests.map((r) => r.showIds.length)).toEqual([50, 10]);
	for (const request of mocks.requests) request.answer(1);
	await settle();
	expect([text(0), text(59)]).toEqual(["1", "1"]);

	view.rerender(page(client, 120));
	expect(mocks.requests.map((r) => r.showIds.length)).toEqual([50, 10, 50, 10]);
	expect([text(0), text(60)]).toEqual(["1", "waiting"]);
	const before = { ...mocks.renders };
	for (const request of mocks.requests.slice(2)) request.answer(2);
	await settle();
	expect([text(0), text(60), text(119)]).toEqual(["1", "2", "2"]);
	expect(mocks.renders["show-0"]).toBe(before["show-0"]);
	expect(mocks.renders["show-60"]).toBeGreaterThan(before["show-60"]);
});

it("keeps a batch usable when another one fails", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(page(client, 120));
	const [first, second, ...later] = mocks.requests;
	first.answer(1);
	second.answer(1);
	for (const request of later) request.fail();
	await settle();
	expect([text(0), text(59), text(60)]).toEqual(["1", "1", "error"]);
});
