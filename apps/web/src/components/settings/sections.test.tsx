import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { BlueskyCrossPostsSection } from "./BlueskyCrossPostsSection";
import { PreferencesSections } from "./PreferencesSections";

// The sections read their own state instead of taking it as props, so the
// context and the network layer are the only things a smoke test has to fake.
const storedSettings = vi.hoisted(() => ({
	timezone: "Europe/Amsterdam",
	timeFormat: "24h",
	watchCountry: "NL",
	streamingServiceIds: [],
	alwaysShowSpoilers: false,
	blueskyCrossPostEnabled: false,
	blueskyCheckInPosts: null as boolean | null,
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		user: null,
		userSettings: storedSettings,
		isAuthenticated: true,
		isLoading: false,
		logout: vi.fn(),
	}),
}));

function Wrapper({ children }: { children: ReactNode }) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return (
		<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
	);
}

describe("settings sections", () => {
	it("persists the completion confetti toggle on this device", () => {
		render(<PreferencesSections />, { wrapper: Wrapper });
		const toggle = screen.getByRole("switch", { name: "Completion confetti" });
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		act(() => toggle.click());
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect(window.localStorage.getItem("opnshelf_completion_confetti")).toBe(
			"false",
		);
		act(() => toggle.click());
		expect(window.localStorage.getItem("opnshelf_completion_confetti")).toBe(
			"true",
		);
	});

	it("marks the picked appearance and persists it for the header toggle", () => {
		render(<PreferencesSections />, { wrapper: Wrapper });

		const dark = screen.getByRole("button", { name: "Dark" });
		act(() => dark.click());

		expect(dark.getAttribute("aria-pressed")).toBe("true");
		expect(
			screen
				.getByRole("button", { name: "System" })
				.getAttribute("aria-pressed"),
		).toBe("false");
		// The header ThemeToggle reads the same store, keyed on this entry.
		expect(window.localStorage.getItem("theme")).toBe("dark");
	});

	it("offers the check-in preference once Bluesky is connected", () => {
		storedSettings.blueskyCrossPostEnabled = true;
		try {
			render(<BlueskyCrossPostsSection />, { wrapper: Wrapper });
			// Not asked yet reads as off.
			expect(
				screen
					.getByRole("switch", { name: "Post check-ins" })
					.getAttribute("aria-checked"),
			).toBe("false");
		} finally {
			storedSettings.blueskyCrossPostEnabled = false;
		}
	});
});
