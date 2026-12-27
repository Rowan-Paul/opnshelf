import type { FollowedActivityItemDto } from "@opnshelf/api";
import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ActivityCard } from "./ActivityCard";
import { ActivityFeed } from "./ActivityFeed";
import { FriendsActivitySection } from "./FriendsActivitySection";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/fixture">{children}</a>
	),
}));
vi.mock("#/components/SpoilerShield", () => ({
	SpoilerShield: ({ children }: { children: React.ReactNode }) => children,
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

it("shows a movie Watch and its Review as one card", () => {
	const watch = {
		...movie("1", "2026-12-21T21:40:00.000Z"),
		overview: "The synopsis",
	};
	const review: FollowedActivityItemDto = {
		...movie("1", "2026-12-21T21:46:00.000Z"),
		id: "review:1",
		type: "review",
		reviewId: "1",
		rating: 10,
		reviewContent: "Still holds up",
	};
	const props = {
		isLoading: false,
		userTimezone: "UTC",
		userTimeFormat: "24h",
	} as const;
	const feed = render(
		<ActivityFeed {...props} activities={[review, watch]} error={null} />,
	);
	expect(screen.getAllByRole("article")).toHaveLength(1);
	expect(screen.getByText("watched and reviewed")).toBeTruthy();
	expect(screen.getByText("Still holds up")).toBeTruthy();
	expect(screen.queryByText("The synopsis")).toBeNull();
	expect(screen.getByText("21:46")).toBeTruthy();
	// The Watch keeps its actions.
	expect(screen.getByText(/^acts on/)).toBeTruthy();
	feed.unmount();

	vi.useFakeTimers({ now: Date.parse("2026-12-21T23:00:00.000Z") });
	try {
		render(<FriendsActivitySection {...props} items={[review, watch]} />);
		expect(screen.getAllByText("Movie")).toHaveLength(1);
		expect(screen.getByText("watched and reviewed")).toBeTruthy();
		expect(screen.getByText("Today, 21:46")).toBeTruthy();
	} finally {
		vi.useRealTimers();
	}
});
