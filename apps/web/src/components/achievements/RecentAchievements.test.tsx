import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AchievementShelf } from "./AchievementShelf";
import { RecentAchievements } from "./RecentAchievements";

const api = vi.hoisted(() => ({
	load: async (): Promise<unknown> => ({ items: [] }),
}));
vi.mock("@opnshelf/api", async (original) => ({
	...(await original<object>()),
	achievementsControllerGetAchievementsOptions: () => ({
		queryKey: ["achievements"],
		queryFn: () => api.load(),
	}),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		search,
	}: {
		children: ReactNode;
		search?: { achievement: string };
	}) => <a href={`#${search?.achievement ?? "all"}`}>{children}</a>,
}));

const unlocks = (own: boolean) => ({
	items: [
		{
			key: "episodes",
			name: "Episodes",
			description: "",
			public: true,
			...(own && { value: 60 }),
			tiers: [
				{
					key: "pilot",
					name: "Pilot",
					threshold: 50,
					requirement: "Watch 50 different episodes",
					summary: "50 different episodes watched",
					unlocked: true,
					unlockedAt: null,
				},
			],
		},
	],
});
const down = async () => {
	throw new Error("down");
};

function show(node: ReactNode, cached?: unknown) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	if (cached) client.setQueryData(["achievements"], cached);
	return render(
		<QueryClientProvider client={client}>{node}</QueryClientProvider>,
	);
}
const row = (isOwner: boolean) => (
	<RecentAchievements handle="rowan.test" isOwner={isOwner} />
);

afterEach(cleanup);

it("links an unlock to its case and the row to all of them", async () => {
	api.load = async () => unlocks(false);
	show(row(false));
	const unlock = await screen.findByRole("link", { name: /Pilot/ });
	expect(unlock.getAttribute("href")).toBe("#pilot");
	expect(
		screen.getByRole("link", { name: "View all" }).getAttribute("href"),
	).toBe("#all");
});

it("hides an empty row from others and explains it to the owner", async () => {
	api.load = async () => ({ items: [] });
	const other = show(row(false));
	await waitFor(() => expect(other.container.innerHTML).toBe(""));
	other.unmount();
	show(row(true));
	expect(await screen.findByText("No achievements unlocked yet.")).toBeTruthy();
});

it("hides a failed row from others and offers the owner a retry", async () => {
	api.load = down;
	const other = show(row(false));
	await waitFor(() => expect(other.container.innerHTML).toBe(""));
	other.unmount();
	show(row(true));
	expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
});

it("drops someone else's cached unlocks when the refresh fails, not your own", async () => {
	api.load = down;
	const other = show(row(false), unlocks(false));
	await waitFor(() => expect(other.container.innerHTML).toBe(""));
	other.unmount();
	const load = vi.fn(down);
	api.load = load;
	show(row(true), unlocks(true));
	await waitFor(() => expect(load).toHaveBeenCalled());
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(screen.getByRole("link", { name: /Pilot/ })).toBeTruthy();
});

it("keeps a cached linked case closed until a refresh allows it", async () => {
	let fail = (_: Error) => {};
	api.load = () =>
		new Promise((_, reject) => {
			fail = reject;
		});
	show(
		<AchievementShelf handle="alex.test" did="did:plc:alex" openTier="pilot" />,
		unlocks(false),
	);
	await screen.findByRole("button", { name: "Pilot, unlocked" });
	expect(screen.queryByRole("dialog")).toBeNull();
	fail(new Error("down"));
	expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(screen.queryByText("Pilot")).toBeNull();
});
