import { dehydrate, QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import {
	loadMovieDetails,
	movieBoundaryDiagnostics,
	movieDetailRouteId,
} from "./movie-loader-diagnostics";

const requestId = "6c754d62-71cf-4bf0-91cf-442aab278187";
const release = "96ff1c7e";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it.each([
	"browser",
	"server",
] as const)("records only categorical response metadata for invalid Movie JSON on the %s", async (runtime) => {
	if (runtime === "server") vi.stubGlobal("window", undefined);
	vi.stubEnv("VITE_RELEASE_SHA", release);
	vi.stubGlobal(
		"fetch",
		async () =>
			new Response('{"title":"do not capture', {
				headers: {
					"content-type": "application/json",
					"x-request-id": requestId,
				},
			}),
	);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const error = await loadMovieDetails(queryClient, "792").catch(
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(SyntaxError);
	const diagnostics = {
		movie_loader_runtime: runtime,
		movie_loader_stage: "after_response",
		api_status: 200,
		api_request_id: requestId,
		api_content_type: "json",
		release,
	};
	if (runtime === "server") {
		expect(warn.mock.calls).toEqual([
			["movie_loader_syntax_error", diagnostics],
		]);
	} else {
		expect(warn).not.toHaveBeenCalled();
		expect(movieBoundaryDiagnostics(movieDetailRouteId, error)).toEqual(
			diagnostics,
		);
	}
});

it("marks a Movie syntax error without matching loader context as unattributed", () => {
	vi.stubEnv("VITE_RELEASE_SHA", release);
	const error = new Error("Unexpected end of input");
	expect(movieBoundaryDiagnostics(movieDetailRouteId, error)).toEqual({
		movie_loader_stage: "unattributed",
		release,
	});
	expect(movieBoundaryDiagnostics("/people", error)).toEqual({});
});

it.each([
	"browser",
	"server",
] as const)("preserves safe Movie HTTP diagnostics across the %s error boundary", async (runtime) => {
	if (runtime === "server") vi.stubGlobal("window", undefined);
	vi.stubEnv("VITE_RELEASE_SHA", release);
	vi.stubGlobal(
		"fetch",
		async () =>
			new Response(
				JSON.stringify({
					statusCode: 404,
					message: "private upstream response body",
				}),
				{
					status: 500,
					headers: {
						"content-type": "application/json",
						"x-request-id": requestId,
						"x-opnshelf-upstream-error": "tmdb_rate_limit",
					},
				},
			),
	);
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const thrown = await loadMovieDetails(queryClient, "792").catch(
		(error: unknown) => error,
	);
	expect(
		JSON.stringify(
			dehydrate(queryClient, { shouldDehydrateQuery: () => true }),
		),
	).not.toContain("private upstream response body");
	const transported = JSON.parse(JSON.stringify(thrown));
	expect(transported).toMatchObject({ statusCode: 500 });
	expect(JSON.stringify(transported)).not.toContain("private");
	expect(movieBoundaryDiagnostics(movieDetailRouteId, transported)).toEqual({
		api_status: 500,
		api_request_id: requestId,
		api_content_type: "json",
		api_error_category: "tmdb_rate_limit",
		movie_loader_runtime: runtime,
		movie_loader_stage: "after_response",
		release,
	});
	expect(movieBoundaryDiagnostics("/people", transported)).toEqual({});
});

it("uses the HTTP status but drops untrusted headers and bodies from an invalid gateway response", async () => {
	vi.stubGlobal(
		"fetch",
		async () =>
			new Response("<html>private gateway error", {
				status: 502,
				headers: {
					"content-type": "text/html",
					"x-request-id": "arbitrary private text",
					"x-opnshelf-upstream-error": "arbitrary private text",
				},
			}),
	);
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const thrown = await loadMovieDetails(queryClient, "792").catch(
		(error: unknown) => error,
	);
	expect(movieBoundaryDiagnostics(movieDetailRouteId, thrown)).toMatchObject({
		api_status: 502,
		api_content_type: "html",
		api_error_category: "unclassified",
	});
	expect(
		movieBoundaryDiagnostics(movieDetailRouteId, thrown),
	).not.toHaveProperty("api_request_id");
	expect(JSON.stringify(thrown)).not.toContain("private");
});
