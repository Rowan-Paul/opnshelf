import type { YearInReviewDto, YearOnOpnshelfDto } from "@opnshelf/api";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { YearInReview } from "./YearInReview";

vi.mock("react-native", () => ({
	Pressable: "pressable",
	ScrollView: "scroll-view",
	StyleSheet: { create: (styles: object) => styles },
	useWindowDimensions: () => ({ width: 390, height: 844 }),
	View: "view",
}));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("expo-image", () => ({ Image: "expo-image" }));
vi.mock("expo-status-bar", () => ({ StatusBar: "status-bar" }));
vi.mock("expo-router", () => ({
	Link: "router-link",
	router: { back: vi.fn(), canGoBack: () => true, replace: vi.fn() },
}));
vi.mock("lucide-react-native", () => ({
	ArrowLeft: "icon",
	ChevronLeft: "icon",
	ChevronRight: "icon",
	Image: "icon",
	Share2: "icon",
	Star: "icon",
}));
vi.mock("react-native-svg", () => ({ default: "svg", Text: "svg-text" }));
vi.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-reanimated", () => ({
	default: { View: "animated-view" },
	Easing: { bezier: () => undefined },
	useAnimatedStyle: (style: () => object) => style(),
	useSharedValue: (value: number) => ({ value }),
	withDelay: (_: number, value: number) => value,
	withTiming: (value: number) => value,
}));
vi.mock("@/components/ui/toast", () => ({
	useToast: () => ({ error: vi.fn() }),
}));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/share-year-in-review", () => ({
	openYearInReviewCard: vi.fn(),
	shareYearInReviewLink: vi.fn(),
}));

const show = {
	mediaId: "9",
	mediaType: "show" as const,
	title: "A Show",
	posterPath: null,
	path: "/shows/9/a-show",
	watchCount: 3,
	rating: null,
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
	months: [{ month: 2, watches: 4, titleCount: 4, titles: [show] }],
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
	firstWatch: null,
	lastWatch: null,
};
const everyone: YearOnOpnshelfDto = {
	year: 2026,
	watchers: 12,
	movieWatches: 10,
	episodeWatches: 10,
	titleCount: 5,
	topShows: [{ ...show, watchers: 4 }],
	topMovies: [],
};

function render(canShare: boolean) {
	let renderer!: ReactTestRenderer;
	act(() => {
		renderer = create(
			<YearInReview
				review={review}
				owner={{ handle: "a.test", displayName: "Ada" }}
				everyone={everyone}
				canShare={canShare}
			/>,
		);
	});
	const text = (node: unknown): string =>
		typeof node === "string"
			? node
			: Array.isArray(node)
				? node.map(text).join("")
				: node && typeof node === "object" && "children" in node
					? text(node.children)
					: "";
	const labels = renderer.root
		.findAll((node) => typeof node.props.accessibilityLabel === "string")
		.map((node) => node.props.accessibilityLabel);
	return { labels, text: text(renderer.toJSON()) };
}

describe("YearInReview", () => {
	it("shows the owner's year beside everyone's and offers sharing", () => {
		const { labels, text } = render(true);
		expect(labels).toContain("Ada's profile");
		expect(labels).toContain("A Show: 3 episodes in February");
		expect(labels).toContain("2024 in Review");
		expect(labels).toContain("Share link");
		expect(text).toContain("and 3 more");
		expect(text).toContain("2 Feb to 5 Mar");
		expect(labels).toContain("2 in February, 1 in March");
		expect(text).toContain("When Ada watched");
		expect(labels).toContain(
			"Mondays. The favourite day of the week, with 3 of 4 Watches. Monday: 3, Thursday: 1",
		);
		expect(text).not.toContain("favourite time");
		expect(text).toContain("12 people watched 10 movies and 10 episodes.");
		expect(text).toContain("1 in every 5 of those Watches was Ada's.");
		expect(text).toContain("4 people, Ada too");
	});

	it("neither shares nor compares a private year", () => {
		const { labels, text } = render(false);
		expect(labels).not.toContain("Share link");
		expect(text).toContain("only you can see this page");
		expect(text).toContain("12 people watched");
		expect(text).not.toContain("1 in every");
		expect(text).not.toContain("Ada too");
	});
});
