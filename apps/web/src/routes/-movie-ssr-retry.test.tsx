import { createMemoryHistory } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-start")>()),
	createIsomorphicFn: () => ({
		server: (server: unknown) => ({ client: () => server }),
	}),
}));
vi.mock("@tanstack/react-start/server", () => ({
	getRequest: () => new Request("https://opnshelf.xyz/movies/42/example"),
	getRequestHeader: () => undefined,
}));
vi.mock("#/env", () => ({ env: { VITE_API_URL: "https://api.example.test" } }));

import { getRouter } from "#/router";

afterEach(() => vi.unstubAllGlobals());

const unavailable = () =>
	Response.json({ statusCode: 503, message: "down" }, { status: 503 });

/** Load the movie page as a server render does, with the app's own router. */
async function loadMoviePage(api: () => Promise<Response>) {
	const fetch = vi.fn(api);
	vi.stubGlobal("fetch", fetch);
	const router = getRouter();
	router.update({
		...router.options,
		history: createMemoryHistory({ initialEntries: ["/movies/42/example"] }),
	});
	await router.load();
	return { calls: fetch.mock.calls.length, match: router.state.matches.at(-1) };
}

it("renders the movie when the API answers 503 once and then works", async () => {
	const movie = { id: 42, title: "Example" };
	const { calls, match } = await loadMoviePage(
		vi
			.fn()
			.mockResolvedValueOnce(unavailable())
			.mockResolvedValue(Response.json(movie)),
	);
	expect(match).toMatchObject({
		routeId: "/movies/$movieId/$movieName/",
		status: "success",
		loaderData: movie,
	});
	expect(calls).toBe(2);
});

it("shows the error page when the API stays down", async () => {
	const { calls, match } = await loadMoviePage(async () => unavailable());
	expect(match).toMatchObject({ status: "error", error: { statusCode: 503 } });
	expect(calls).toBe(2);
});
