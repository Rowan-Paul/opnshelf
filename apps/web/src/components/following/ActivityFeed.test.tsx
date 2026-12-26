import type { FollowedActivityItemDto } from "@opnshelf/api";
import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ActivityFeed } from "./ActivityFeed";
import { FriendsActivitySection } from "./FriendsActivitySection";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/fixture">{children}</a>
	),
}));
vi.mock("#/components/FeedItemActions", () => ({ default: () => null }));

function movie(id: string, activityAt: string): FollowedActivityItemDto {
	return {
		id,
		type: "movie",
		actor: {
			did: "alex",
			handle: "alex.test",
			followersCount: 0,
			followingCount: 0,
		},
		movieId: id,
		title: `Movie ${id}`,
		activityAt,
		createdAt: activityAt,
	};
}

it("shows ActivityCard-shaped skeletons while the first page loads", () => {
	render(<ActivityFeed activities={[]} isLoading error={null} />);
	expect(screen.getAllByTestId("activity-card-skeleton")).toHaveLength(3);
});

it("uses the shared error copy when the feed fails to load", () => {
	render(
		<ActivityFeed activities={[]} isLoading={false} error={new Error("x")} />,
	);
	expect(screen.getByText("Couldn't load activity.")).toBeTruthy();
});

it("puts each day under one heading and only the time on its cards", () => {
	render(
		<ActivityFeed
			activities={[
				movie("1", "2025-12-21T21:40:00.000Z"),
				movie("2", "2025-12-21T04:05:00.000Z"),
				movie("3", "2025-12-20T10:00:00.000Z"),
			]}
			isLoading={false}
			error={null}
			userTimezone="UTC"
			userTimeFormat="24h"
		/>,
	);
	expect(
		screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
	).toEqual(["Sunday, December 21, 2025", "Saturday, December 20, 2025"]);
	const sunday = within(
		screen.getByRole("region", { name: "Sunday, December 21, 2025" }),
	);
	expect(sunday.getByText("21:40")).toBeTruthy();
	expect(sunday.getByText("04:05")).toBeTruthy();
	expect(sunday.queryByText("Movie 3")).toBeNull();
});

it("names the day on Home preview rows and rolls it over at midnight", () => {
	vi.useFakeTimers({ now: Date.parse("2026-12-21T23:59:30.000Z") });
	try {
		render(
			<FriendsActivitySection
				items={[movie("1", "2026-12-21T21:40:00.000Z")]}
				isLoading={false}
				userTimezone="UTC"
				userTimeFormat="24h"
			/>,
		);
		expect(screen.getByText("Today, 21:40")).toBeTruthy();
		act(() => vi.advanceTimersByTime(60_000));
		expect(screen.getByText("Yesterday, 21:40")).toBeTruthy();
	} finally {
		vi.useRealTimers();
	}
});
