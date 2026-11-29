import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	HeadContent,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PostHogPageviewTracker } from "./PageviewTracker";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("./provider", () => ({ posthog: { capture } }));

it("captures the loaded title for each movie, including same-section navigation", async () => {
	let resolveNextMovie!: (title: string) => void;
	const nextMovie = new Promise<string>((resolve) => {
		resolveNextMovie = resolve;
	});
	const root = createRootRoute({
		component: () => (
			<>
				<HeadContent />
				<PostHogPageviewTracker />
				<Outlet />
			</>
		),
	});
	const movies = createRoute({
		getParentRoute: () => root,
		path: "/movies/$movieId/$movieName",
		component: Outlet,
	});
	const detail = createRoute({
		getParentRoute: () => movies,
		path: "/",
		loader: ({ params }) =>
			params.movieId === "1" ? "Love (2015)" : nextMovie,
		head: ({ loaderData }) => ({
			meta: [{ title: `${loaderData} | Movies | Opnshelf` }],
		}),
	});
	const router = createRouter({
		routeTree: root.addChildren([movies.addChildren([detail])]),
		history: createMemoryHistory({ initialEntries: ["/movies/1/-"] }),
		defaultPendingMs: 0,
		defaultPendingMinMs: 0,
	});

	render(<RouterProvider router={router} />);
	await waitFor(() =>
		expect(capture).toHaveBeenNthCalledWith(1, "$pageview", {
			$current_url: window.location.origin,
			$pathname: "/movies",
			previous_route_section: null,
			resolved_page_title: "Love (2015) | Movies | Opnshelf",
		}),
	);
	expect(document.title).toBe("Love (2015) | Movies | Opnshelf");

	let navigation: Promise<void> | undefined;
	await act(() => {
		navigation = router.navigate({
			to: "/movies/$movieId/$movieName",
			params: { movieId: "2", movieName: "the-game" },
		});
	});
	expect(capture).toHaveBeenCalledTimes(1);

	await act(async () => {
		resolveNextMovie("The Game (1997)");
		await navigation;
	});
	expect(document.title).toBe("The Game (1997) | Movies | Opnshelf");
	expect(capture).toHaveBeenNthCalledWith(2, "$pageview", {
		$current_url: window.location.origin,
		$pathname: "/movies",
		previous_route_section: "movies",
		resolved_page_title: "The Game (1997) | Movies | Opnshelf",
	});
	expect(capture).toHaveBeenCalledTimes(2);
});
