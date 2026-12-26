import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SeasonRow from "./SeasonRow";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));

it("asks before removing a watched season", () => {
	const onUnmarkSeasonWatched = vi.fn();
	render(
		<SeasonRow
			season={{ id: 1, season_number: 2, episode_count: 10 }}
			showId="1"
			showName="test-show"
			isFullyWatched
			onMarkSeasonWatched={vi.fn()}
			onUnmarkSeasonWatched={onUnmarkSeasonWatched}
			isProcessingSeason={false}
			isAuthenticated
		/>,
	);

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
