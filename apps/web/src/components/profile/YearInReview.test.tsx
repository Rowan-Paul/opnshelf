import type { YearInReviewDto } from "@opnshelf/api";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { YearInReview } from "./YearInReview";

vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		children,
		...props
	}: {
		to: string;
		params?: Record<string, string>;
		children: React.ReactNode;
	}) => (
		<a
			href={to.replace(/\$(\w+)/g, (_, key) => params?.[key] ?? "")}
			{...props}
		>
			{children}
		</a>
	),
}));
afterEach(cleanup);

const review: YearInReviewDto = {
	year: 2026,
	years: [2026, 2024],
	movieWatches: 1,
	episodeWatches: 3,
	showCount: 1,
	activeDays: 2,
	longestStreak: 1,
	busiestDay: { date: "2026-02-02", count: 3 },
	monthlyWatches: [1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
	topShows: [
		{
			mediaId: "9",
			mediaType: "show",
			title: "A Show",
			posterPath: null,
			path: "/shows/9/a-show",
			watchCount: 3,
			rating: null,
		},
	],
	topMovies: [],
	firstWatch: {
		title: "Opening Movie",
		path: "/movies/7/x",
		date: "2026-01-01",
	},
	lastWatch: null,
};

describe("YearInReview", () => {
	it("offers the link, the image card and the nearest year with Watches", () => {
		render(<YearInReview review={review} handle="a.test" canShare />);
		expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
		expect(
			screen.getByRole("link", { name: "Image card" }).getAttribute("href"),
		).toBe("/api/og?handle=a.test&year=2026&format=portrait");
		expect(
			screen.getByRole("link", { name: "2024 in Review" }).getAttribute("href"),
		).toBe("/profile/a.test/year/2024");
		expect(
			screen.getByRole("link", { name: "A Show" }).getAttribute("href"),
		).toBe("/shows/9/a-show");
		expect(screen.queryByText("Top movies")).toBeNull();
		expect(screen.getByText("1 January")).toBeTruthy();
	});

	it("does not offer sharing while the Watches are private", () => {
		render(<YearInReview review={review} handle="a.test" canShare={false} />);
		expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
		expect(screen.queryByRole("link", { name: "Image card" })).toBeNull();
		expect(screen.getByText(/only you can see this page/)).toBeTruthy();
	});

	it("shows an empty year without share actions", () => {
		render(
			<YearInReview
				review={{ ...review, year: 2025, movieWatches: 0, episodeWatches: 0 }}
				handle="a.test"
				canShare
			/>,
		);
		expect(screen.getByText("No dated Watches in 2025.")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
	});
});
