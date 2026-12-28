import type { YearInReviewDto, YearOnOpnshelfDto } from "@opnshelf/api";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const show = {
	mediaId: "9",
	mediaType: "show" as const,
	title: "A Show",
	posterPath: null,
	path: "/shows/9/a-show",
	watchCount: 3,
	rating: null,
};
const owner = { did: "did:plc:ada", handle: "a.test", displayName: "Ada" };
const everyone: YearOnOpnshelfDto = {
	year: 2026,
	watchers: 12,
	movieWatches: 10,
	episodeWatches: 10,
	titleCount: 5,
	topShows: [{ ...show, watchers: 4 }],
	topMovies: [],
};
const review: YearInReviewDto = {
	year: 2026,
	years: [2026, 2024],
	movieWatches: 1,
	episodeWatches: 3,
	utcYearWatches: 4,
	showCount: 1,
	activeDays: 2,
	longestStreak: 1,
	longestStreakStart: "2026-02-02",
	busiestDay: { date: "2026-02-02", count: 3 },
	months: [{ month: 2, watches: 3, titleCount: 4, titles: [{ ...show }] }],
	weekdayWatches: [3, 0, 0, 1, 0, 0, 0],
	topShows: [
		{
			...show,
			firstDate: "2026-02-02",
			lastDate: "2026-03-05",
			monthWatches: [0, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
		},
	],
	topMovies: [],
	firstWatch: {
		title: "Opening Movie",
		path: "/movies/7/x",
		posterPath: null,
		date: "2026-01-01",
	},
	lastWatch: {
		title: "Closing Movie",
		path: "/movies/8/x",
		posterPath: null,
		date: "2026-03-05",
	},
};

describe("YearInReview", () => {
	it("offers the link, the image card and the nearest year with Watches", () => {
		render(
			<YearInReview isOwner={false} review={review} owner={owner} canShare />,
		);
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
		expect(
			screen.getByRole("heading", { name: "First Watch, 1 January" }),
		).toBeTruthy();
		expect(
			screen.getByText(
				(_, element) =>
					element?.tagName === "P" &&
					element.textContent === "63 days from first to last",
			),
		).toBeTruthy();
	});

	it("stands on its own: names the owner and links back to the profile", () => {
		render(
			<YearInReview isOwner={false} review={review} owner={owner} canShare />,
		);
		expect(
			screen.getByRole("heading", { level: 1, name: "Ada's 2026 in Review" }),
		).toBeTruthy();
		expect(screen.getByRole("link", { name: "Ada" }).getAttribute("href")).toBe(
			"/profile/a.test",
		);
	});

	it("files each title under its month and says what was left out", () => {
		render(
			<YearInReview isOwner={false} review={review} owner={owner} canShare />,
		);
		expect(
			screen
				.getByRole("link", { name: "A Show: 3 episodes in February" })
				.getAttribute("href"),
		).toBe("/shows/9/a-show");
		expect(screen.getByText("and 3 more")).toBeTruthy();
	});

	it("tells when a top show was watched", () => {
		render(
			<YearInReview isOwner={false} review={review} owner={owner} canShare />,
		);
		expect(screen.getByText("2 Feb to 5 Mar")).toBeTruthy();
		const months = screen.getByText(
			"2 episodes in February, 1 episode in March",
		);
		// The keyboard's way to what the bars' tooltips say.
		months.focus();
		expect(document.activeElement).toBe(months);
	});

	it("talks to the owner, and about them to anyone else", () => {
		const props = { review, owner, everyone, canShare: true };
		const { container, rerender } = render(<YearInReview {...props} isOwner />);
		const about = container.textContent;
		expect(about).toContain("Your 2026 in Review");
		expect(about).toContain("You watched 1 movie and 3 episodes in 2026.");
		expect(about).toContain("Everything you watched");
		expect(about).toContain("When you watched");
		expect(about).toContain("but you watched something on 2 days.");
		expect(about).toContain("of those was yours.");
		expect(about).toContain("4 people, you too");
		// Only the link back to the profile still names them.
		expect(about?.match(/Ada/g)).toHaveLength(1);

		rerender(<YearInReview {...props} isOwner={false} />);
		expect(container.textContent).not.toMatch(/\byou(rs?)?\b/i);
	});

	it("charts the hours only when it is given them", () => {
		const props = { review, owner, canShare: true };
		const { rerender } = render(<YearInReview isOwner={false} {...props} />);
		expect(
			screen.getByRole("heading", { name: "When Ada watched" }),
		).toBeTruthy();
		expect(screen.getByRole("heading", { name: "Mondays" })).toBeTruthy();
		expect(screen.queryByText(/popular time/)).toBeNull();

		const hourWatches = Array<number>(24).fill(0);
		hourWatches[20] = 4;
		rerender(
			<YearInReview
				isOwner={false}
				{...props}
				hours={{ hourWatches, untimedWatches: 0 }}
			/>,
		);
		expect(
			screen.getByRole("heading", { name: "20:00 to 21:00" }),
		).toBeTruthy();
	});

	it("names the bar the pointer is on", async () => {
		vi.stubGlobal(
			"ResizeObserver",
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
		const { container } = render(
			<YearInReview isOwner={false} review={review} owner={owner} canShare />,
		);
		const bars = container.querySelectorAll(
			".group\\/bars [data-slot=tooltip-trigger]",
		);
		// One month and two weekdays have Watches; an empty bar has nothing to say.
		expect(bars).toHaveLength(3);
		fireEvent.pointerMove(bars[2] as Element);
		expect((await screen.findByRole("tooltip")).textContent).toBe(
			"Thursday: 1 Watch",
		);
	});

	it("sets the year beside everyone's, without counting private Watches", () => {
		const props = { review, owner, everyone };
		const { rerender } = render(
			<YearInReview isOwner={false} {...props} canShare />,
		);
		expect(
			screen.getByText("12 people watched 10 movies and 10 episodes."),
		).toBeTruthy();
		expect(screen.getByText("1 in every 5 of those was Ada's.")).toBeTruthy();
		expect(screen.getByText("4 people, Ada too")).toBeTruthy();

		rerender(<YearInReview isOwner={false} {...props} canShare={false} />);
		expect(screen.queryByText(/1 in every/)).toBeNull();
		expect(screen.queryByText(/Ada too/)).toBeNull();

		rerender(
			<YearInReview isOwner={false} {...props} everyone={undefined} canShare />,
		);
		expect(screen.queryByText("Meanwhile on Opnshelf")).toBeNull();
	});

	it("does not offer sharing while the Watches are private", () => {
		render(
			<YearInReview
				isOwner={false}
				review={review}
				owner={owner}
				canShare={false}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
		expect(screen.queryByRole("link", { name: "Image card" })).toBeNull();
		expect(screen.getByText(/only you can see this page/)).toBeTruthy();
	});

	it("shows an empty year without share actions", () => {
		render(
			<YearInReview
				isOwner={false}
				review={{ ...review, year: 2025, movieWatches: 0, episodeWatches: 0 }}
				owner={owner}
				canShare
			/>,
		);
		expect(screen.getByText("Nothing on the shelf for 2025.")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
	});
});
