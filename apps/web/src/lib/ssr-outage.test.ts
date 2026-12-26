import {
	authControllerLogout,
	moviesControllerGetMovieDetailsOptions,
	retryTransientFailures,
} from "@opnshelf/api";
import { getRequest } from "@tanstack/react-start/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_MEDIA_CACHE_CONTROL } from "./cache-control";
import { applyCatalogEdgeCache } from "./catalog-edge-cache";

let side: "server" | "client" = "server";
vi.mock("@tanstack/react-start", () => ({
	createIsomorphicFn: () => ({
		server: (server: (...args: unknown[]) => unknown) => ({
			client:
				(client: (...args: unknown[]) => unknown) =>
				(...args: unknown[]) =>
					(side === "server" ? server : client)(...args),
		}),
	}),
}));
vi.mock("@tanstack/react-start/server", () => ({
	getRequest: vi.fn(),
	getRequestHeader: vi.fn(),
}));
vi.mock("#/env", () => ({ env: { VITE_API_URL: "https://api.example.test" } }));

const { setupApiClient } = await import("./api");
const { getContext } = await import(
	"#/integrations/tanstack-query/root-provider"
);
const {
	applyOutageStatus,
	reportIncompleteRender,
	SSR_API_DEADLINE_MS,
	SSR_RETRY_DELAY_MS,
} = await import("./ssr-outage");
setupApiClient();

const movie = moviesControllerGetMovieDetailsOptions({
	path: { movieId: "42" },
});
const refused = () => Promise.reject(new TypeError("fetch failed"));
const unavailable = (status: number) => async () =>
	Response.json({ statusCode: status }, { status });
const delayed = (ms: number, answer: () => Promise<Response>) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms)).then(answer);
/** Like the real fetch: never answers, but rejects when it is aborted. */
const hang = (request: Request) =>
	new Promise<Response>((_, reject) =>
		request.signal.addEventListener("abort", () =>
			reject(request.signal.reason),
		),
	);

/** Start a loader's query and record how it ends. */
function load(fetch: (request: Request) => Promise<Response>) {
	const calls = vi.fn(fetch);
	vi.stubGlobal("fetch", calls);
	const { queryClient } = getContext();
	const outcome = queryClient.ensureQueryData(movie).then(
		(data) => ({ data }),
		(error: unknown) => ({ error }),
	);
	return { calls, outcome, queryClient };
}

beforeEach(() => {
	side = "server";
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("API calls during a server render", () => {
	it.each([
		404, 429, 500, 501,
	])("does not ask again after HTTP %i", async (status) => {
		const { calls, outcome } = load(async () =>
			Response.json({ statusCode: status }, { status }),
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(await outcome).toMatchObject({ error: { statusCode: status } });
		expect(calls).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		["a failed connection", refused],
		["HTTP 502", unavailable(502)],
		["HTTP 503", unavailable(503)],
		["HTTP 504", unavailable(504)],
	])("asks once more after %s", async (_, fail) => {
		const { calls, outcome } = load(
			vi
				.fn()
				.mockImplementationOnce(fail)
				.mockResolvedValue(Response.json({ id: 42 })),
		);
		await vi.advanceTimersByTimeAsync(SSR_RETRY_DELAY_MS);
		expect(await outcome).toEqual({ data: { id: 42 } });
		expect(calls).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each([
		["failed connection", refused],
		["HTTP 503", unavailable(503)],
	])("gives up after the second %s", async (_, fail) => {
		const { calls, outcome } = load(fail);
		await vi.advanceTimersByTimeAsync(SSR_RETRY_DELAY_MS);
		expect(await outcome).toHaveProperty("error");
		expect(calls).toHaveBeenCalledTimes(2);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("gives the retry only what is left of the time limit", async () => {
		const slow = SSR_API_DEADLINE_MS - 1000;
		const { calls, outcome } = load(
			vi
				.fn()
				.mockImplementationOnce(() => delayed(slow, unavailable(503)))
				.mockImplementation(hang),
		);
		await vi.advanceTimersByTimeAsync(slow + SSR_RETRY_DELAY_MS);
		expect(calls).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1000 - SSR_RETRY_DELAY_MS);
		expect(await outcome).toMatchObject({ error: { name: "TimeoutError" } });
		expect(calls).toHaveBeenCalledTimes(2);
	});

	it("does not start a retry once the time limit has passed", async () => {
		const { calls, outcome } = load(() =>
			delayed(SSR_API_DEADLINE_MS - 100, unavailable(503)),
		);
		await vi.advanceTimersByTimeAsync(SSR_API_DEADLINE_MS + SSR_RETRY_DELAY_MS);
		expect(await outcome).toMatchObject({ error: { statusCode: 503 } });
		expect(calls).toHaveBeenCalledTimes(1);
	});

	it("does not repeat a write", async () => {
		const calls = vi.fn(unavailable(503));
		vi.stubGlobal("fetch", calls);
		const write = authControllerLogout();
		await vi.advanceTimersByTimeAsync(SSR_RETRY_DELAY_MS);
		await write;
		expect(calls).toHaveBeenCalledTimes(1);
	});

	it("stops waiting for an API that never answers, without a retry", async () => {
		const { calls, outcome } = load(hang);
		await vi.advanceTimersByTimeAsync(SSR_API_DEADLINE_MS);
		expect(await outcome).toMatchObject({ error: { name: "TimeoutError" } });
		expect(calls).toHaveBeenCalledTimes(1);
	});

	it("stops waiting for an answer that stalls halfway", async () => {
		const { calls, outcome } = load(
			async (request) =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode("{"));
							request.signal.addEventListener("abort", () =>
								controller.error(request.signal.reason),
							);
						},
					}),
				),
		);
		await vi.advanceTimersByTimeAsync(SSR_API_DEADLINE_MS);
		expect(await outcome).toMatchObject({ error: { name: "TimeoutError" } });
		expect(calls).toHaveBeenCalledTimes(1);
	});

	it("cancels the call and its timer when the render is torn down", async () => {
		const { calls, queryClient } = load(hang);
		await vi.advanceTimersByTimeAsync(0);
		queryClient.clear();
		await vi.advanceTimersByTimeAsync(0);
		expect(calls.mock.calls[0][0].signal.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});

it("leaves the browser's retry policy alone", () => {
	side = "client";
	const { queries } = getContext().queryClient.getDefaultOptions();
	expect(queries?.retry).toBe(retryTransientFailures);
	expect(queries).not.toHaveProperty("retryDelay");
});

it("puts no deadline on the browser's API calls", async () => {
	side = "client";
	vi.resetModules();
	const api = await import("@opnshelf/api");
	(await import("./api")).setupApiClient();
	const calls = vi.fn(hang);
	vi.stubGlobal("fetch", calls);
	void api.moviesControllerGetMovieDetails({ path: { movieId: "42" } });
	await vi.advanceTimersByTimeAsync(SSR_API_DEADLINE_MS);
	expect(calls).toHaveBeenCalledTimes(1);
	expect(calls.mock.calls[0][0].signal.aborted).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});

describe("a page without its main content", () => {
	const request = () =>
		new Request("https://opnshelf.xyz/people/7/name", {
			headers: { accept: "text/html" },
		});
	const html = (status = 200) =>
		new Response("<html></html>", {
			status,
			headers: {
				"Cache-Control": PUBLIC_MEDIA_CACHE_CONTROL,
				"Content-Type": "text/html",
			},
		});

	it.each([
		["no answer", new TypeError("fetch failed")],
		["HTTP 503", { statusCode: 503 }],
		["HTTP 429", { statusCode: 429 }],
	])("answers 503 after %s and stays out of the edge cache", async (_, error) => {
		const page = request();
		vi.mocked(getRequest).mockReturnValue(page);
		reportIncompleteRender(error);
		const response = applyCatalogEdgeCache(
			page,
			applyOutageStatus(page, html()),
		);
		expect(response.status).toBe(503);
		expect(response.headers.get("Retry-After")).toBe("60");
		expect(response.headers.get("Cloudflare-CDN-Cache-Control")).toBe(
			"no-store",
		);
		expect(await response.text()).toBe("<html></html>");
		// Another visitor's render is unaffected.
		expect(applyOutageStatus(request(), html()).status).toBe(200);
	});

	it.each([
		401, 403, 404,
	])("keeps the status when the API answered %i", (statusCode) => {
		const page = request();
		vi.mocked(getRequest).mockReturnValue(page);
		reportIncompleteRender({ statusCode });
		expect(applyOutageStatus(page, html()).status).toBe(200);
	});

	it("does not touch an error page", () => {
		const page = request();
		vi.mocked(getRequest).mockReturnValue(page);
		reportIncompleteRender({ statusCode: 503 });
		expect(applyOutageStatus(page, html(404)).status).toBe(404);
	});
});
