import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ShelfWatchButton } from "./WatchingCheckIn";

vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({
		userSettings: { timezone: "America/Los_Angeles", timeFormat: "24h" },
	}),
}));

vi.mock("#/lib/use-watching-check-in", () => ({
	useWatchingCheckIn: () => ({ active: null, pending: false }),
}));

it("shows the latest Watch in local 24-hour time under On shelf", () => {
	render(
		<ShelfWatchButton
			title="Example movie"
			target={{ mediaId: "movie:42" }}
			count={2}
			busy={false}
			history={{
				watchHistory: [
					{ id: "latest", watchedDate: "2026-01-02T03:45:00.000Z" },
					{ id: "earlier", watchedDate: "2025-12-30T12:00:00.000Z" },
				],
				onDeleteEntry: vi.fn(),
				onEditEntry: vi.fn(),
			}}
			onLog={vi.fn()}
			onRemove={vi.fn()}
		/>,
	);

	expect(
		screen.getByRole("button", { name: /Last watched Jan 1, 2026.*19:45/ }),
	).toBeTruthy();
});
