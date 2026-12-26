import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Link,
	notFound,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DefaultErrorComponent, NotFoundComponent } from "./ErrorBoundary";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { captureException },
}));

/** A new object each time, as every failed request creates its own error. */
const apiDown = () => ({ statusCode: 503, message: "Internal server error" });
const loader = vi.fn<() => Promise<string>>();
const MoviePage = vi.fn(() => <h1>Movie page</h1>);

/**
 * The app's shape: only the root route has an error component, and its
 * beforeLoad makes a retry replace the error page while it is still loading.
 */
async function open(path: string) {
	const rootRoute = createRootRoute({
		beforeLoad: () => new Promise<void>((resolve) => setTimeout(resolve, 5)),
		component: () => (
			<main tabIndex={-1}>
				<Outlet />
			</main>
		),
		errorComponent: (props) => (
			<main tabIndex={-1}>
				<DefaultErrorComponent {...props} />
			</main>
		),
		notFoundComponent: NotFoundComponent,
	});
	const router = createRouter({
		routeTree: rootRoute.addChildren([
			createRoute({
				getParentRoute: () => rootRoute,
				path: "/",
				component: () => <Link to="/search">Open movie</Link>,
			}),
			createRoute({
				getParentRoute: () => rootRoute,
				path: "/search",
				loader,
				component: MoviePage,
			}),
		]),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	render(<RouterProvider router={router} />);
	await screen.findByRole(path === "/" ? "link" : "heading");
	return router;
}
const tryAgain = () => screen.findByRole("button", { name: "Try Again" });
const heading = (name: string) => screen.findByRole("heading", { name });

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	cleanup();
	loader.mockReset();
	MoviePage.mockReset();
	MoviePage.mockImplementation(() => <h1>Movie page</h1>);
	captureException.mockClear();
	vi.restoreAllMocks();
});

it.each([
	["the first load", false],
	["a navigation", true],
])("loads the page again after %s failed", async (_, navigate) => {
	loader.mockRejectedValueOnce(apiDown()).mockResolvedValue("movie");
	await open(navigate ? "/" : "/search");
	if (navigate) fireEvent.click(screen.getByRole("link"));

	const button = await tryAgain();
	button.focus();
	fireEvent.click(button);

	await heading("Movie page");
	expect(loader).toHaveBeenCalledTimes(2);
	expect(screen.queryByRole("alert")).toBeNull();
	await waitFor(() =>
		expect(document.activeElement).toBe(screen.getByRole("main")),
	);
});

it("keeps a working, focused button when the retry fails too", async () => {
	loader
		.mockRejectedValueOnce(apiDown())
		.mockRejectedValueOnce(apiDown())
		.mockResolvedValue("movie");
	await open("/search");

	const button = await tryAgain();
	button.focus();
	fireEvent.click(button);
	await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
	await waitFor(async () =>
		expect(document.activeElement).toBe(await tryAgain()),
	);
	// Each failure is reported once, however often its page is mounted.
	expect(captureException).toHaveBeenCalledTimes(2);
	expect(screen.getByRole("alert").textContent).toContain(
		"Something went wrong",
	);

	fireEvent.click(await tryAgain());
	await heading("Movie page");
	expect(loader).toHaveBeenCalledTimes(3);
});

it("loads once for a double press", async () => {
	let answer: (value: string) => void = () => {};
	loader.mockRejectedValueOnce(apiDown()).mockImplementation(
		() =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	);
	await open("/search");
	const button = await tryAgain();
	button.focus();
	fireEvent.click(button);
	fireEvent.click(button);
	await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
	const busy = await screen.findByRole("button", { name: "Trying again…" });
	expect(busy.getAttribute("aria-disabled")).toBe("true");
	expect(document.activeElement).toBe(busy);
	fireEvent.click(busy);
	await act(async () => answer("movie"));
	await heading("Movie page");
	expect(loader).toHaveBeenCalledTimes(2);
});

it("shows the not-found page, without asking again, when the retry answers 404", async () => {
	loader.mockRejectedValueOnce(apiDown()).mockImplementation(async () => {
		throw notFound();
	});
	await open("/search");
	fireEvent.click(await tryAgain());
	await heading("Page not found");
	expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(loader).toHaveBeenCalledTimes(2);
});

it("recovers a page that failed while rendering", async () => {
	loader.mockResolvedValue("movie");
	let broken = true;
	MoviePage.mockImplementation(() => {
		if (broken) throw new Error("Render failed");
		return <h1>Movie page</h1>;
	});
	await open("/search");
	const button = await tryAgain();
	broken = false;
	fireEvent.click(button);
	await heading("Movie page");
});

it("stays busy until the loader answers after a page failed while rendering", async () => {
	let answer: (value: string) => void = () => {};
	loader.mockResolvedValueOnce("movie").mockImplementation(
		() =>
			new Promise((resolve) => {
				answer = resolve;
			}),
	);
	let broken = true;
	MoviePage.mockImplementation(() => {
		if (broken) throw new Error("Render failed");
		return <h1>Movie page</h1>;
	});
	await open("/search");
	const button = await tryAgain();
	button.focus();
	fireEvent.click(button);
	fireEvent.click(button);
	await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
	// Long enough for a background reload to have resolved early.
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
	const busy = screen.getByRole("button", { name: "Trying again…" });
	expect(document.activeElement).toBe(busy);
	fireEvent.click(busy);
	// The old data keeps failing; only the new answer renders.
	broken = false;
	await act(async () => answer("movie"));
	await heading("Movie page");
	expect(loader).toHaveBeenCalledTimes(2);
	await waitFor(() =>
		expect(document.activeElement).toBe(screen.getByRole("main")),
	);
});

it("leaves focus alone on a page opened during a retry", async () => {
	loader
		.mockRejectedValueOnce(apiDown())
		.mockImplementation(() => new Promise(() => {}));
	const router = await open("/search");
	const button = await tryAgain();
	button.focus();
	fireEvent.click(button);
	await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
	await act(() => router.navigate({ to: "/" }));
	await screen.findByRole("link", { name: "Open movie" });
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(document.activeElement).toBe(document.body);
});
