import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { useScreenTracking } from "./screen-tracking";

const mocks = vi.hoisted(() => ({
	pathname: "/",
	segments: ["(tabs)"],
	screen: vi.fn(),
	setPage: vi.fn(),
}));
vi.mock("expo-router", () => ({
	usePathname: () => mocks.pathname,
	useSegments: () => mocks.segments,
	useGlobalSearchParams: () => ({}),
}));
vi.mock("./posthog", () => ({
	noteCurrentPathname: vi.fn(),
	posthog: { screen: mocks.screen },
	setAnalyticsPage: mocks.setPage,
}));

function Tracker() {
	useScreenTracking();
	return null;
}
let renderer: ReactTestRenderer;
afterEach(() => act(() => renderer.unmount()));

it("reports each page once and never the handle in its address", () => {
	act(() => {
		renderer = create(<Tracker />);
	});
	for (const [pathname, segments] of [
		["/profile/alice.test", ["profile", "[handle]"]],
		["/profile/bob.test", ["profile", "[handle]"]],
		["/profile/bob.test/achievements", ["profile", "[handle]", "achievements"]],
		["/movies/1/a", ["movies", "[id]", "[name]"]],
		["/movies/2/b", ["movies", "[id]", "[name]"]],
		["/private-path", ["+not-found"]],
	] as const) {
		mocks.pathname = pathname;
		mocks.segments = [...segments];
		act(() => renderer.update(<Tracker />));
	}
	expect(mocks.screen.mock.calls).toEqual([
		["home", { page: "/", previous_screen: null }],
		["profile", { page: "/profile/*", previous_screen: "home" }],
		[
			"profile",
			{ page: "/profile/*/achievements", previous_screen: "profile" },
		],
		["movies", { page: "/movies/*/*", previous_screen: "profile" }],
		["movies", { page: "/movies/*/*", previous_screen: "movies" }],
		["not-found", { page: "/not-found", previous_screen: "movies" }],
	]);
	expect(mocks.setPage).toHaveBeenLastCalledWith("/not-found");
});
