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
		params: {} as Record<string, unknown>,
		href: "/shows/1",
	},
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { captureException },
}));
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({
		invalidate,
		history: { back: vi.fn() },
		latestLocation: { href: route.href },
		state: {
			matches: [
				{ routeId: "__root__" },
				{ routeId: route.id, params: route.params },
			],
		},
	}),
	useRouterState: () => false,
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
afterEach(() => {
	cleanup();
	captureException.mockClear();
});
it("keeps focus on Try Again when the router mounts the error page anew", () => {
	const error = { statusCode: 503, message: "Internal server error" };
	const { rerender } = render(<DefaultErrorComponent key="1" error={error} />);
	const button = screen.getByRole("button", { name: "Try Again" });
	button.focus();
	rerender(<DefaultErrorComponent key="2" error={error} />);
	const replacement = screen.getByRole("button", { name: "Try Again" });
	expect(replacement).not.toBe(button);
	expect(document.activeElement).toBe(replacement);
});

it("does not take focus on another page that fails later", () => {
	const first = render(<DefaultErrorComponent error={new Error("One")} />);
	screen.getByRole("button", { name: "Try Again" }).focus();
	first.unmount();
	const previous = route.href;
	try {
		route.href = "/shows/2";
		render(<DefaultErrorComponent error={new Error("Two")} />);
		expect(document.activeElement).toBe(document.body);
	} finally {
		route.href = previous;
	}
});

it("names failed pages using the route template without capturing path values", () => {
	const error = { statusCode: 500, message: "Internal server error" };
	render(<DefaultErrorComponent error={error} />);
	expect(captureException).toHaveBeenCalledWith(error, {
		error_boundary: "tanstack_router",
		route_template: route.id,
		http_status: 500,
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
			route_template: movieDetailRouteId,
			http_status: 500,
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
	try {
		render(<DefaultErrorComponent error={new TypeError(message)} />);
		fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
		expect(reload).toHaveBeenCalledOnce();
		expect(invalidate).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});
it("captures a Movie credits 404 with only the numeric catalogue ID in its URL", () => {
	const previous = route.id;
	try {
		route.id = "/movies/$movieId/$movieName/credits";
		route.params = { movieId: "792", movieName: "private-slug" };
		render(
			<DefaultErrorComponent
				error={{ statusCode: 404, message: "Movie not found" }}
			/>,
		);
		expect(captureException.mock.lastCall?.[1]).toMatchObject({
			page_url: "https://opnshelf.xyz/movies/792/-/credits",
			http_status: 404,
			route_template: route.id,
		});
		expect(JSON.stringify(captureException.mock.lastCall)).not.toContain(
			"private-slug",
		);
	} finally {
		route.id = previous;
		route.params = {};
	}
});

it("does not invent a URL or HTTP status for a private route runtime error", () => {
	const previous = route.id;
	try {
		route.id = "/profile/$handle/";
		route.params = { handle: "private-handle" };
		render(<DefaultErrorComponent error={new Error("Request failed")} />);
		expect(captureException.mock.lastCall?.[1]).toEqual({
			error_boundary: "tanstack_router",
			route_template: "/profile/$handle/",
			$issue_name: "Page failed: /profile/$handle/",
		});
	} finally {
		route.id = previous;
		route.params = {};
	}
});
