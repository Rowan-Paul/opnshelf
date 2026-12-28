import { client } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProfileLibraryPage } from "./ProfileLibraryPage";
import { ProfileListsPage } from "./ProfileListsPage";

// What a page of cards costs: Season and Show cards share one progress request,
// and episode cards read the history of their show once per show.

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
	useNavigate: () => vi.fn(),
	useElementScrollRestoration: () => undefined,
	useLocation: () => ({ pathname: "/", href: "/", state: {} }),
}));
vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ user: { did: "did:example:one" }, isAuthenticated: true }),
}));
vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("#/components/settings/PrivacySection", () => ({
	PrivacySection: () => null,
}));

const at = (mediaType: string, showId: string, s?: number, e?: number) => ({
	id: [mediaType, showId, s, e].join("-"),
	mediaType,
	mediaId: showId,
	seasonNumber: s,
	episodeNumber: e,
	format: "dvd",
	createdAt: "2026-10-02",
	media: { title: `Show ${showId}` },
});
const items = [
	at("show", "1"),
	at("season", "2", 2),
	at("episode", "3", 1, 1),
	at("episode", "3", 1, 2),
	at("episode", "3", 0, 5),
	at("episode", "4", 0, 1),
];

let paths: string[] = [];
beforeEach(() => {
	paths = [];
	client.setConfig({ baseUrl: "https://api.test" });
	vi.stubGlobal("fetch", async (request: Request) => {
		const { pathname } = new URL(request.url);
		paths.push(pathname);
		if (pathname.startsWith("/library/")) return Response.json(items);
		if (pathname.endsWith("/watchlist"))
			return Response.json({
				name: "Watchlist",
				updatedAt: "2026-09-01",
				total: items.length,
				watchedCount: 0,
				items,
			});
		return Response.json(pathname === "/shows/progress" ? { items: [] } : []);
	});
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it.each([
	["Library", <ProfileLibraryPage key="l" userDid="did:example:one" />],
	[
		"List",
		<ProfileListsPage
			key="l"
			userDid="did:example:one"
			handle="test"
			selectedListSlug="watchlist"
			isOwner
		/>,
	],
])("reads one history per show with episodes on a %s page", async (_name, page) => {
	render(
		<QueryClientProvider client={new QueryClient()}>
			{page}
		</QueryClientProvider>,
	);
	expect(await screen.findAllByRole("article")).toHaveLength(items.length);
	await vi.waitFor(() => expect(paths).toContain("/shows/progress"));
	const cards = paths.filter((path) => path.startsWith("/shows/"));
	expect(cards.filter((path) => path === "/shows/progress")).toHaveLength(1);
	expect(cards.filter((path) => path !== "/shows/progress")).toHaveLength(2);
});
