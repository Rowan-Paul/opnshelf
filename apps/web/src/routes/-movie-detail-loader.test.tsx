import { QueryClient } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "./movies/$movieId/$movieName/index";

afterEach(cleanup);

function loadDetail(queryClient: QueryClient) {
	const loader = Route.options.loader;
	if (typeof loader !== "function")
		throw new Error("Expected movie detail loader");

	return loader({
		context: { queryClient },
		params: { movieId: "12345", movieName: "example" },
	} as Parameters<typeof loader>[0]);
}

it("returns a router 404 for a missing movie on the movie detail page", async () => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValue({
		statusCode: 404,
		message: "Movie not found",
	});
	const root = createRootRoute({
		component: Outlet,
		notFoundComponent: () => <h1>Page not found</h1>,
		errorComponent: () => <h1>Unexpected error</h1>,
	});
	const detail = createRoute({
		getParentRoute: () => root,
		path: "/movies/$movieId/$movieName",
		loader: () => loadDetail(queryClient),
	});
	const router = createRouter({
		routeTree: root.addChildren([detail]),
		history: createMemoryHistory({
			initialEntries: ["/movies/12345/example"],
		}),
	});

	render(<RouterProvider router={router} />);
	await screen.findByRole("heading", { name: "Page not found" });
});

it.each([
	{ statusCode: 503, message: "Movie not found" },
	new Error("Network request failed"),
])("keeps unexpected movie detail loader failures unchanged (%s)", async (error) => {
	const queryClient = new QueryClient();
	vi.spyOn(queryClient, "ensureQueryData").mockRejectedValueOnce(error);

	await expect(loadDetail(queryClient)).rejects.toBe(error);
});
