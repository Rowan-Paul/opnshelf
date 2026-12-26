import type { FollowedActivityItemDto } from "@opnshelf/api";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ActivityCard } from "./ActivityCard";
import { FriendsActivitySection } from "./FriendsActivitySection";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/fixture">{children}</a>
	),
}));
vi.mock("#/components/FeedItemActions", () => ({
	default: (props: { seasonNumber?: number; episodeNumber?: number }) => (
		<p>{`acts on ${props.seasonNumber}/${props.episodeNumber}`}</p>
	),
}));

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

it("shows a special as the episode it is", () => {
	const special: FollowedActivityItemDto = {
		...movie("1", "2026-12-21T21:40:00.000Z"),
		type: "episode",
		movieId: undefined,
		showId: "7",
		showTitle: "Severance",
		seasonNumber: 0,
		episodeNumber: 5,
		episodeName: "Behind the scenes",
	};
	const card = render(<ActivityCard activity={special} />);
	expect(screen.getByText("S0E5 - Behind the scenes")).toBeTruthy();
	expect(screen.getByText("acts on 0/5")).toBeTruthy();
	card.unmount();

	render(<FriendsActivitySection items={[special]} isLoading={false} />);
	expect(screen.getByText("S0E5 - Behind the scenes")).toBeTruthy();
});
