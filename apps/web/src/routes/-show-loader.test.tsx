import { QueryClient } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	isNotFound,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "./shows/$showId/$showName/index";

const { capture, captureException } = vi.hoisted(() => ({
	capture: vi.fn(),
	captureException: vi.fn(),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture, captureException },
}));

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

function loadShow(
	queryClient: QueryClient,
	params = { showId: "32637", showName: "example" },
) {
	const loader = Route.options.loader;
	if (typeof loader !== "function") throw new Error("Expected show loader");
	return loader({
		context: { queryClient },
		params,
	} as Parameters<typeof loader>[0]);
}

it("uses the not-found route when the API cannot find the show", async () => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValueOnce({
		statusCode: 404,
		message: "Show not found",
	});
	await expect(loadShow(queryClient)).rejects.toSatisfy(isNotFound);
});

it.each([
	{ status: 503, message: "Show not found" },
	new Error("Network request failed"),
])("keeps unexpected show failures in the error boundary (%s)", async (error) => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValueOnce(error);
	await expect(loadShow(queryClient)).rejects.toBe(error);
});

it.each([
	["32637", "https://opnshelf.xyz/shows/32637/-"],
	["not-a-tmdb-id", null],
])("reports only a safe diagnostic link for show ID %s", async (showId, showUrl) => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValue({
		statusCode: 404,
		message: "Show not found",
	});
	const root = createRootRoute({ component: Outlet });
	const show = createRoute({
		getParentRoute: () => root,
		path: "/shows/$showId/$showName",
		component: Outlet,
	});
	const detail = createRoute({
		getParentRoute: () => show,
		path: "/",
		loader: ({ params }) => loadShow(queryClient, params),
		notFoundComponent: Route.options.notFoundComponent,
	});
	const router = createRouter({
		routeTree: root.addChildren([show.addChildren([detail])]),
		history: createMemoryHistory({
			initialEntries: [
				`/shows/${showId}/private-slug?token=private-query#private-fragment`,
			],
		}),
		defaultPendingMs: 0,
		defaultPendingMinMs: 0,
	});

	render(
		<StrictMode>
			<RouterProvider router={router} />
		</StrictMode>,
	);
	await screen.findByRole("heading", { name: "Page not found" });
	if (showUrl) {
		await waitFor(() =>
			expect(capture).toHaveBeenCalledWith("show_page_not_found", {
				show_url: showUrl,
				http_status: 404,
			}),
		);
		expect(capture).toHaveBeenCalledTimes(1);
	} else {
		expect(capture).not.toHaveBeenCalled();
	}
	expect(captureException).not.toHaveBeenCalled();
	queryClient.clear();
});
