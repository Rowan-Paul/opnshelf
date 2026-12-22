import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOUR_REPLAY_EVENT, TOUR_VERSION, WelcomeTour } from "./WelcomeTour";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), navigate: vi.fn() }));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useMutation: () => ({ mutate: mocks.mutate }),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => mocks.navigate,
	useRouterState: () => "/search",
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		isAuthenticated: true,
		user: { needsOnboarding: false },
		userSettings: { welcomeTourWebVersion: TOUR_VERSION },
	}),
}));

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			disconnect() {}
		},
	);
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

function startTour() {
	render(<WelcomeTour />);
	fireEvent(window, new Event(TOUR_REPLAY_EVENT));
	expect(screen.getByRole("dialog")).toBeTruthy();
}

it("ends on Escape when focus is outside the card", () => {
	startTour();
	fireEvent.keyDown(document.body, { key: "Escape" });
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(mocks.mutate).toHaveBeenCalledOnce();
});

it("ends on Escape when focus is on a button in the card", () => {
	startTour();
	const next = screen.getByRole("button", { name: "Next" });
	next.focus();
	fireEvent.keyDown(next, { key: "Escape" });
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(mocks.mutate).toHaveBeenCalledOnce();
});

it("ignores Escape while no step is showing", () => {
	render(<WelcomeTour />);
	fireEvent.keyDown(document.body, { key: "Escape" });
	expect(mocks.mutate).not.toHaveBeenCalled();
});
