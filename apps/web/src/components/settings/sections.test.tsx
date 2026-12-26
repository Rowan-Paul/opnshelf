import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { AccountSection } from "./AccountSection";
import { BlueskyCrossPostsSection } from "./BlueskyCrossPostsSection";
import { DeleteAccountSection } from "./DeleteAccountSection";
import { NotificationEmailSection } from "./NotificationEmailSection";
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

const user = {
	did: "did:plc:test",
	handle: "rowan.opnshelf.social",
	displayName: "Rowan",
	avatar: null,
	blueskyProfileUrl: "https://bsky.app/profile/rowan.opnshelf.social",
	tangledProfileUrl: null,
	showBlueskyOnProfile: true,
	showTangledOnProfile: true,
	// biome-ignore lint/suspicious/noExplicitAny: partial UserDto is enough here
} as any;

describe("settings sections", () => {
	it("renders the preference sections with the stored settings", () => {
		render(<PreferencesSections />, { wrapper: Wrapper });

		expect(screen.getByText("Appearance")).toBeDefined();
		expect(screen.getByText("Time & Region")).toBeDefined();
		expect(screen.getByText("Streaming")).toBeDefined();
		expect(screen.getByText("My services")).toBeDefined();
		expect(screen.getByText("Reviews")).toBeDefined();
		expect(screen.queryByRole("heading", { name: "Notifications" })).toBeNull();
		// timeFormat "24h" → the 24-hour switch is on.
		expect(screen.getByRole("switch", { name: /24-hour time/i })).toBeDefined();
	});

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

	it("renders notifications separately from preferences", () => {
		render(<NotificationEmailSection />, { wrapper: Wrapper });

		expect(
			screen.getByRole("heading", { name: "Email delivery" }),
		).toBeDefined();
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

	it("renders the account section from the passed user", () => {
		render(<AccountSection user={user} />, { wrapper: Wrapper });

		expect(
			(screen.getByLabelText("Display name") as HTMLInputElement).value,
		).toBe("Rowan");
		expect((screen.getByLabelText("Handle") as HTMLInputElement).value).toBe(
			"@rowan.opnshelf.social",
		);
		// Only Bluesky resolved, so its toggle is live and Tangled's is disabled.
		expect(screen.getByText("View profile")).toBeDefined();
		expect(screen.getAllByText("Not found")).toHaveLength(1);
		expect(
			screen.getByText(/turn on are shown on your Opnshelf profile/),
		).toBeDefined();
		expect(
			screen
				.getByRole("switch", { name: "Show Bluesky link on your profile" })
				.hasAttribute("disabled"),
		).toBe(false);
		expect(
			screen
				.getByRole("switch", { name: "Show Tangled link on your profile" })
				.hasAttribute("disabled"),
		).toBe(true);
	});

	it("renders the Bluesky integration as disconnected", () => {
		render(<BlueskyCrossPostsSection />, { wrapper: Wrapper });

		expect(
			screen.getByRole("heading", { name: "Bluesky Cross-posts" }),
		).toBeDefined();
		expect(screen.getByRole("button", { name: "Connect" })).toBeDefined();
		expect(screen.queryByRole("switch", { name: "Post check-ins" })).toBeNull();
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

	it("renders the danger zone without an active deletion job", () => {
		render(<DeleteAccountSection />, { wrapper: Wrapper });

		expect(screen.getByText("Danger Zone")).toBeDefined();
		expect(
			screen.getByRole("button", { name: /Delete Account/ }),
		).toBeDefined();
		// No job yet, so neither dialog is mounted.
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
