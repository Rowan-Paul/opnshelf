import type { AchievementDto } from "@opnshelf/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AchievementShelf } from "./AchievementShelf";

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

const movies = (own: boolean, isPublic = true): AchievementDto => ({
	key: "movies",
	name: "Movies",
	description: "",
	public: isPublic,
	...(own && { value: 12 }),
	tiers: [
		{
			key: "opening-night",
			name: "Opening Night",
			threshold: 10,
			requirement: "Watch 10 different movies",
			summary: "10 different movies watched",
			unlocked: true,
			unlockedAt: "2026-12-09T20:00:00.000Z",
		},
		{
			key: "regular",
			name: "Regular",
			threshold: 50,
			requirement: "Watch 50 different movies",
			summary: "50 different movies watched",
			unlocked: false,
			unlockedAt: null,
		},
	],
});

function show(props: Partial<Parameters<typeof AchievementShelf>[0]> = {}) {
	return render(
		<QueryClientProvider
			client={
				new QueryClient({ defaultOptions: { queries: { retry: false } } })
			}
		>
			<AchievementShelf
				handle="rowan.test"
				did="did:plc:rowan"
				isOwner
				{...props}
			/>
		</QueryClientProvider>,
	);
}

afterEach(cleanup);

it("opens a case, moves within the track and shares only what is unlocked", async () => {
	api.load = async () => ({ items: [movies(true)] });
	show();
	fireEvent.click(
		await screen.findByRole("button", { name: "Opening Night, unlocked" }),
	);
	expect(screen.getByRole("dialog").textContent).toContain(
		"Unlocked 9 December 2026",
	);
	expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();

	fireEvent.click(screen.getByRole("button", { name: "Next" }));
	expect(screen.getByRole("dialog").textContent).toContain(
		"12 of 50, 38 to go",
	);
	expect(screen.queryByRole("button", { name: "Share" })).toBeNull();

	fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
	await waitFor(() =>
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Regular, locked",
		),
	);
});

it("explains why a Private Shelf unlock cannot be shared", async () => {
	api.load = async () => ({ items: [movies(true, false)] });
	show({ openTier: "opening-night" });
	expect((await screen.findByRole("dialog")).textContent).toContain(
		"Your Shelf is Private",
	);
	expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
});

it("does not open a locked tier from a link for someone else", async () => {
	api.load = async () => ({ items: [movies(false)] });
	show({ isOwner: false, openTier: "regular" });
	await screen.findByRole("button", { name: "Opening Night, unlocked" });
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(screen.queryByText(/Regular/)).toBeNull();
});

it("offers the owner a retry and hides a failure from others", async () => {
	api.load = async () => {
		throw new Error("down");
	};
	const own = show();
	expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
	own.unmount();
	const { container } = show({ isOwner: false });
	await waitFor(() => expect(container.innerHTML).toBe(""));
});

it("closes a linked case when Back removes it from the address", async () => {
	api.load = async () => ({ items: [movies(true)] });
	const client = new QueryClient();
	const shelf = (openTier?: string) => (
		<QueryClientProvider client={client}>
			<AchievementShelf
				handle="rowan.test"
				did="did:plc:rowan"
				isOwner
				openTier={openTier}
			/>
		</QueryClientProvider>
	);
	const { rerender } = render(shelf("opening-night"));
	expect(await screen.findByRole("dialog")).toBeTruthy();
	rerender(shelf());
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
