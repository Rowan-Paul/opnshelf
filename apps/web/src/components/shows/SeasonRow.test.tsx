import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import SeasonRow from "./SeasonRow";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));

const row = (
	onUnmarkSeasonWatched: () => void,
	props: Partial<ComponentProps<typeof SeasonRow>> = {},
) => (
	<SeasonRow
		season={{ id: 1, season_number: 2, episode_count: 10 }}
		showId="1"
		showName="test-show"
		isFullyWatched
		onMarkSeasonWatched={vi.fn()}
		onUnmarkSeasonWatched={onUnmarkSeasonWatched}
		isProcessingSeason={false}
		isAuthenticated
		{...props}
	/>
);

it("asks before removing a watched season", () => {
	const onUnmarkSeasonWatched = vi.fn();
	render(row(onUnmarkSeasonWatched));

	fireEvent.click(screen.getByRole("button", { name: /on shelf/i }));
	expect(onUnmarkSeasonWatched).not.toHaveBeenCalled();
	expect(
		screen.getByRole("dialog", { name: "Remove all watches?" }).textContent,
	).toContain(
		"This will remove all watches of Season 2. This action cannot be undone.",
	);

	fireEvent.click(screen.getByRole("button", { name: "Remove all" }));
	expect(onUnmarkSeasonWatched).toHaveBeenCalledTimes(1);
});

it.each([
	[
		"Cancel",
		() => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
	],
	[
		"Escape",
		() => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
	],
])("returns focus to the season's button after %s", async (_name, close) => {
	const onUnmarkSeasonWatched = vi.fn();
	render(row(onUnmarkSeasonWatched));
	const opener = screen.getByRole("button", { name: /on shelf/i });
	opener.focus();
	fireEvent.click(opener);
	expect(document.activeElement).not.toBe(opener);

	close();

	await waitFor(() => expect(document.activeElement).toBe(opener));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(onUnmarkSeasonWatched).not.toHaveBeenCalled();
});

it.each([
	["gone", { isAuthenticated: false }],
	["disabled", { isProcessingSeason: true }],
])("closes when the removal leaves its button %s", async (_name, after) => {
	const view = render(row(() => view.rerender(row(vi.fn(), after))));
	const opener = screen.getByRole("button", { name: /on shelf/i });
	opener.focus();
	fireEvent.click(opener);

	fireEvent.click(screen.getByRole("button", { name: "Remove all" }));

	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	// Radix hands focus back a tick after the dialog has gone.
	await new Promise((done) => setTimeout(done));
	expect(document.activeElement).toBe(document.body);
});
