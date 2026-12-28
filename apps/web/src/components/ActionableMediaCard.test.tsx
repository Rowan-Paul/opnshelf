import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ActionableMediaCard from "./ActionableMediaCard";

const mocks = vi.hoisted(() => ({
	showProgress: {
		episodesWatched: 2,
		episodesTotal: 2,
		state: "complete",
		percentage: 100,
		remainingEpisodes: 0,
	},
	markShowWatched: vi.fn(),
	unmarkShowWatched: vi.fn(),
	markSeasonWatched: vi.fn(),
	unmarkSeasonWatched: vi.fn(),
	seasons: [] as unknown[],
}));

afterEach(() => {
	mocks.showProgress = {
		episodesWatched: 2,
		episodesTotal: 2,
		state: "complete",
		percentage: 100,
		remainingEpisodes: 0,
	};
	mocks.markShowWatched.mockReset();
	mocks.unmarkShowWatched.mockReset();
	mocks.markSeasonWatched.mockReset();
	mocks.unmarkSeasonWatched.mockReset();
	mocks.seasons = [];
});

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));

vi.mock("#/integrations/posthog/provider", () => ({
	posthog: { capture: vi.fn() },
}));

vi.mock("#/lib/auth-context", () => ({
	useAuth: () => ({ userSettings: undefined }),
}));

vi.mock("#/lib/hooks/useWatchActions", () => ({
	useWatchActions: () => ({
		markMovieWatched: vi.fn(),
		unmarkMovieWatched: vi.fn(),
		markEpisodeWatched: vi.fn(),
		unmarkEpisodeWatched: vi.fn(),
		markShowWatched: mocks.markShowWatched,
		unmarkShowWatched: mocks.unmarkShowWatched,
		markSeasonWatched: mocks.markSeasonWatched,
		unmarkSeasonWatched: mocks.unmarkSeasonWatched,
		isMarkShowPending: false,
	}),
}));

// Three episode Watches of one show: S1E1 twice, S1E2 once. For a whole-show
// card the 3 is the number of records a removal would delete — not a count of
// times the show was watched, which is why it must not reach the badge.
const showWatchHistory = [
	{ seasonNumber: 1, episodeNumber: 1 },
	{ seasonNumber: 1, episodeNumber: 1 },
	{ seasonNumber: 1, episodeNumber: 2 },
];

vi.mock("#/lib/hooks", () => ({
	useListItemStatus: () => ({
		isInWatchlist: false,
		isInFavorites: false,
		otherLists: [],
		customListsWithStatus: [],
		userLists: [],
		listsForItem: [],
	}),
	useListActions: vi.fn(() => ({
		addToList: vi.fn(),
		removeFromList: vi.fn(),
		toggleWatchlist: vi.fn(),
		toggleFavorites: vi.fn(),
		isPending: false,
		pendingRetry: () => undefined,
		cancelPendingAdd: vi.fn(),
	})),
	useMediaWatchStatus: () => ({
		isWatched: true,
		movieWatchCount: showWatchHistory.length,
		episodeWatchCount: (season: number, episode: number) =>
			showWatchHistory.filter(
				(w) => w.seasonNumber === season && w.episodeNumber === episode,
			).length,
	}),
	useShowProgressForShow: () => ({
		data: {
			items: [{ showId: "1", ...mocks.showProgress, seasons: mocks.seasons }],
		},
		isLoading: false,
		isError: false,
	}),
}));

describe("ActionableMediaCard dialogs", () => {
	it("mounts Manage lists only once it is opened", async () => {
		const { useListActions } = await import("#/lib/hooks");
		vi.mocked(useListActions).mockClear();
		render(
			<ActionableMediaCard id="1" title="Test Show" posterUrl="" type="show" />,
		);
		expect(useListActions).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Add to list" }));
		screen.getByRole("dialog", { name: 'Add "Test Show" to lists' });
	});

	it.each([
		["Manage lists", "Add to list", 'Add "Test Show" to lists'],
		[
			"mark remaining",
			"2 of 4 episodes watched. Mark remaining watched",
			"Mark remaining episodes watched?",
		],
		[
			"remove all",
			"3 watches logged. Remove from shelf",
			"Remove all watches?",
		],
	])("opens, closes and reopens %s under StrictMode", (kind, trigger, dialog) => {
		mocks.showProgress = {
			episodesWatched: 2,
			episodesTotal: 4,
			state: "partial",
			percentage: 50,
			remainingEpisodes: 2,
		};
		render(
			<StrictMode>
				<ActionableMediaCard
					id="1"
					title="Test Show"
					posterUrl=""
					type={kind === "remove all" ? "movie" : "show"}
				/>
			</StrictMode>,
		);
		for (let opening = 0; opening < 2; opening++) {
			expect(screen.queryByRole("dialog")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: trigger }));
			fireEvent.keyDown(screen.getByRole("dialog", { name: dialog }), {
				key: "Escape",
			});
		}
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

describe("ActionableMediaCard Watch count", () => {
	it("confirms before marking the remaining show episodes watched", () => {
		mocks.showProgress = {
			episodesWatched: 135,
			episodesTotal: 159,
			state: "partial",
			percentage: 85,
			remainingEpisodes: 24,
		};
		render(
			<ActionableMediaCard id="1" title="Test Show" posterUrl="" type="show" />,
		);

		fireEvent.click(
			screen.getByRole("button", {
				name: "135 of 159 episodes watched. Mark remaining watched",
			}),
		);

		expect(mocks.markShowWatched).not.toHaveBeenCalled();
		expect(
			screen.getByRole("heading", {
				name: "Mark remaining episodes watched?",
			}),
		).toBeTruthy();
		expect(
			screen.getByText(
				"This will add Watches for the 24 remaining aired episodes of Test Show.",
			),
		).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Mark remaining" }));
		expect(mocks.markShowWatched).toHaveBeenCalledTimes(1);
	});

	it("asks, without a count, before removing a complete show", () => {
		render(
			<ActionableMediaCard id="1" title="Test Show" posterUrl="" type="show" />,
		);
		const remove = screen.getByRole("button", { name: /remove from shelf/i });

		fireEvent.click(remove);
		expect(mocks.unmarkShowWatched).not.toHaveBeenCalled();
		expect(
			screen.getByRole("dialog", { name: "Remove all watches?" }).textContent,
		).toContain(
			"This will remove all watches of Test Show. This action cannot be undone.",
		);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(mocks.unmarkShowWatched).not.toHaveBeenCalled();

		fireEvent.click(remove);
		fireEvent.click(screen.getByRole("button", { name: "Remove all" }));
		expect(mocks.unmarkShowWatched).toHaveBeenCalledTimes(1);
	});

	it("states that episode's own count on an episode card of the same show", () => {
		render(
			<ActionableMediaCard
				id="1"
				title="Test Show"
				posterUrl=""
				type="show"
				seasonNumber={1}
				episodeNumber={1}
			/>,
		);

		// 2, not the show's 3: S1E1 was watched twice.
		expect(
			screen.getByRole("button", {
				name: "2 watches logged. Remove from shelf",
			}).textContent,
		).toContain("2");
	});
});

describe("ActionableMediaCard for one Season", () => {
	const season = (state: string, episodesWatched: number) => ({
		seasonNumber: 2,
		state,
		episodesWatched,
		episodesTotal: 9,
		remainingEpisodes: 9 - episodesWatched,
		percentage: 0,
	});
	const renderSeason = (seasonNumber = 2) =>
		render(
			<ActionableMediaCard
				id="1"
				title="Test Show"
				posterUrl=""
				type="show"
				seasonNumber={seasonNumber}
			/>,
		);
	afterEach(() => {
		expect(mocks.markShowWatched).not.toHaveBeenCalled();
		expect(mocks.unmarkShowWatched).not.toHaveBeenCalled();
	});

	it("removes only that Season, by name, after asking", () => {
		mocks.showProgress.state = "partial";
		mocks.seasons = [season("complete", 9)];
		renderSeason();
		fireEvent.click(screen.getByRole("button", { name: "Remove from shelf" }));
		expect(screen.getByRole("dialog").textContent).toContain(
			"This will remove all watches of Test Show Season 2.",
		);
		fireEvent.click(screen.getByRole("button", { name: "Remove all" }));
		expect(mocks.unmarkSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
	});

	it("marks only what remains of that Season", () => {
		mocks.seasons = [season("partial", 3)];
		renderSeason();
		fireEvent.click(
			screen.getByRole("button", {
				name: "3 of 9 episodes watched. Mark remaining watched",
			}),
		);
		screen.getByText(
			"This will add Watches for the 6 remaining aired episodes of Test Show Season 2.",
		);
		fireEvent.click(screen.getByRole("button", { name: "Mark remaining" }));
		expect(mocks.markSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
	});

	it("marks an unwatched Season of a watched show", () => {
		mocks.seasons = [season("unwatched", 0)];
		renderSeason();
		fireEvent.click(screen.getByRole("button", { name: "Add to shelf" }));
		expect(mocks.markSeasonWatched).toHaveBeenCalledExactlyOnceWith(2);
	});

	it("offers no check mark when the Season's progress is unknown", () => {
		mocks.seasons = [season("complete", 9)];
		renderSeason(0);
		expect(screen.queryByRole("button", { name: /shelf|watched/ })).toBeNull();
	});
});

// An older API, or a cached answer, leaves out the 0 of a special.
it.each([
	["episode", { episodeNumber: 1 }],
	["episode", { seasonNumber: 2 }],
	["season", {}],
] as const)("offers no actions on an incomplete %s item %o", (mediaType, coords) => {
	render(
		<ActionableMediaCard
			id="1"
			title="Test Show"
			posterUrl=""
			type="show"
			mediaType={mediaType}
			{...coords}
		/>,
	);
	expect(screen.queryAllByRole("button")).toEqual([]);
});
