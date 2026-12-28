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
vi.mock("./provider", () => ({
	posthog: { capture },
	setAnalyticsPage: vi.fn(),
}));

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
			page: "/movies/*/*",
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
		page: "/movies/*/*",
		previous_route_section: "movies",
		resolved_page_title: "The Game (1997) | Movies | Opnshelf",
	});
	expect(capture).toHaveBeenCalledTimes(2);
});

it("captures each profile page once, whoever it belongs to", async () => {
	capture.mockClear();
	const root = createRootRoute({
		component: () => (
			<>
				<PostHogPageviewTracker />
				<Outlet />
			</>
		),
	});
	const pages = ["/profile/$handle", "/profile/$handle/achievements"].map(
		(path) =>
			createRoute({ getParentRoute: () => root, path, component: Outlet }),
	);
	const router = createRouter({
		routeTree: root.addChildren(pages),
		history: createMemoryHistory({ initialEntries: ["/profile/alice.test"] }),
	});
	render(<RouterProvider router={router} />);
	await waitFor(() => expect(capture).toHaveBeenCalledTimes(1));
	for (const to of [
		"/profile/bob.test",
		"/profile/bob.test/achievements",
		"/profile/alice.test/achievements",
	])
		await act(() => router.navigate({ to }));
	expect(capture.mock.calls.map(([, properties]) => properties)).toEqual([
		{
			$current_url: window.location.origin,
			$pathname: "/profile",
			page: "/profile/*",
			previous_route_section: null,
		},
		{
			$current_url: window.location.origin,
			$pathname: "/profile",
			page: "/profile/*/achievements",
			previous_route_section: "profile",
		},
	]);
});
