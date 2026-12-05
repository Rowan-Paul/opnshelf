import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
	loadMovieDetails,
	movieDetailRouteId,
} from "#/lib/movie-loader-diagnostics";
import { DefaultErrorComponent } from "./ErrorBoundary";

const { captureException, invalidate, route } = vi.hoisted(() => ({
	captureException: vi.fn(),
	invalidate: vi.fn(),
	route: {
		id: "/shows/$showId/$showName/seasons/$seasonNumber/episodes/$episodeNumber",
	},
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { captureException },
}));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({
		invalidate,
		history: { back: vi.fn() },
		state: {
			matches: [{ routeId: "__root__" }, { routeId: route.id }],
		},
	}),
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
afterEach(() => {
	cleanup();
	captureException.mockClear();
});
it("names failed pages using the route template without capturing path values", () => {
	const error = { statusCode: 500, message: "Internal server error" };
	render(<DefaultErrorComponent error={error} />);
	expect(captureException).toHaveBeenCalledWith(error, {
		error_boundary: "tanstack_router",
		$issue_name:
			"Page failed: /shows/$showId/$showName/seasons/$seasonNumber/episodes/$episodeNumber (HTTP 500)",
	});
});

it("captures a Movie 500 with sanitized correlation properties", async () => {
	const requestId = "6c754d62-71cf-4bf0-91cf-442aab278187";
	const previous = route.id;
	try {
		route.id = movieDetailRouteId;
		vi.stubEnv("VITE_RELEASE_SHA", "96ff1c7e");
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response(JSON.stringify({ message: "opaque private body" }), {
					status: 500,
					headers: {
						"content-type": "application/json",
						"x-request-id": requestId,
						"x-opnshelf-upstream-error": "tmdb_http_error",
					},
				}),
		);
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const error = await loadMovieDetails(queryClient, "792").catch(
			(error: unknown) => error,
		);
		render(<DefaultErrorComponent error={error} />);
		expect(captureException).toHaveBeenCalledOnce();
		expect(captureException.mock.lastCall?.[1]).toEqual({
			error_boundary: "tanstack_router",
			$issue_name: "Page failed: /movies/$movieId/$movieName/ (HTTP 500)",
			api_status: 500,
			api_request_id: requestId,
			api_content_type: "json",
			api_error_category: "tmdb_http_error",
			movie_loader_runtime: "browser",
			movie_loader_stage: "after_response",
			release: "96ff1c7e",
		});
		expect(JSON.stringify(captureException.mock.lastCall)).not.toContain(
			"opaque private body",
		);
	} finally {
		route.id = previous;
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	}
});

it.each([
	"error loading dynamically imported module: https://opnshelf.xyz/assets/settings-old.js",
	"Failed to fetch dynamically imported module: https://opnshelf.xyz/assets/settings-old.js",
	"Importing a module script failed.",
])("reloads the document to recover a cached module rejection: %s", (message) => {
	const reload = vi.fn();
	vi.stubGlobal("window", { location: { reload } });
	const reset = vi.fn();
	try {
		render(
			<DefaultErrorComponent error={new TypeError(message)} reset={reset} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
		expect(reload).toHaveBeenCalledOnce();
		expect(reset).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});
it("resets ordinary route errors without reloading", () => {
	const reset = vi.fn();
	render(
		<DefaultErrorComponent error={new Error("Request failed")} reset={reset} />,
	);
	fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
	expect(reset).toHaveBeenCalledOnce();
});
