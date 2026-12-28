import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		login: vi.fn(),
		isAuthenticated: false,
		isLoading: false,
	}),
}));
vi.mock("@tanstack/react-router", async () => ({
	...(await vi.importActual<typeof import("@tanstack/react-router")>(
		"@tanstack/react-router",
	)),
	useNavigate: () => vi.fn(),
	useSearch: () => ({}),
	Link: ({ children }: { children: React.ReactNode }) => (
		<span>{children}</span>
	),
}));
vi.mock("@tanstack/react-query", async () => ({
	...(await vi.importActual<typeof import("@tanstack/react-query")>(
		"@tanstack/react-query",
	)),
	useQuery: () => ({ data: [], isFetching: false }),
}));

const { env } = vi.hoisted(() => ({
	env: {
		VITE_API_URL: "https://api.example.test",
		VITE_PDS_HANDLE_DOMAIN: "opnshelf.social",
		VITE_SITE_URL: undefined as string | undefined,
	},
}));
vi.mock("#/env", () => ({ env }));

import { Route } from "./login";

afterEach(cleanup);

function renderLogin(siteUrl: string | undefined) {
	env.VITE_SITE_URL = siteUrl;
	const Page = Route.options.component;
	if (!Page) throw new Error("Missing login page");
	render(<Page />);
}

it("warns on Staging and drops the hint that any handle works", () => {
	renderLogin("https://staging.opnshelf.xyz");
	const notice = screen.getByRole("region", { name: /This is Staging/ });
	expect(notice.textContent).toContain("Use an opnshelf.social account");
	expect(screen.queryByText(/That works here too/)).toBeNull();
});

it.each([
	"https://opnshelf.xyz",
	undefined,
])("keeps the normal login page for %s", (siteUrl) => {
	renderLogin(siteUrl);
	expect(screen.queryByText(/This is Staging/)).toBeNull();
	expect(screen.getByText(/That works here too/)).toBeTruthy();
});
