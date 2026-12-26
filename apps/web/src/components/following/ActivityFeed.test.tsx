import type { FollowedActivityItemDto } from "@opnshelf/api";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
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
