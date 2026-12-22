import type { PropsWithChildren } from "react";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UpNextTile } from "@/components/up-next/UpNextTile";
import { UpNextPreview } from "./UpNextPreview";

const mocks = vi.hoisted(() => ({ useUpNext: vi.fn(), fontScale: 1 }));
function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	View: host("View"),
	Pressable: host("Pressable"),
	useWindowDimensions: () => ({ fontScale: mocks.fontScale }),
}));
vi.mock("expo-router", () => ({ Link: host("Link") }));
vi.mock("lucide-react-native", () => ({ Tv: host("Tv") }));
vi.mock("@/components/home/SectionHeader", () => ({
	SectionHeader: host("SectionHeader"),
}));
vi.mock("@/components/tour/WelcomeTour", () => ({
	TourAnchor: host("TourAnchor"),
}));
vi.mock("@/components/ui/states", () => ({
	EmptyState: host("EmptyState"),
	ErrorState: host("ErrorState"),
}));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/components/up-next/UpNextTile", () => ({
	UpNextTile: host("UpNextTile"),
}));
vi.mock("@/lib/use-up-next", () => ({ useUpNext: mocks.useUpNext }));

const queue = (length: number) =>
	Array.from({ length }, (_, index) => ({
		showId: String(index),
		nextEpisode: { seasonNumber: 1, episodeNumber: 1 },
	}));

function renderAt(width: number) {
	let renderer: ReactTestRenderer | undefined;
	act(() => {
		renderer = create(<UpNextPreview handle="synthetic.test" />);
	});
	if (!renderer) throw new Error("Preview did not render");
	const view = renderer;
	const [list] = view.root.findAll(
		(node) => String(node.type) === "View" && node.props.onLayout,
	);
	act(() => list.props.onLayout({ nativeEvent: { layout: { width } } }));
	return view;
}

const tileWidths = (view: ReactTestRenderer) =>
	view.root.findAllByType(UpNextTile).map((tile) => tile.props.style.width);

const skeletons = (view: ReactTestRenderer) =>
	view.root.findAll(
		(node) =>
			String(node.type) === "View" &&
			String(node.props.className).includes("animate-pulse"),
	);

beforeEach(() => {
	mocks.fontScale = 1;
	mocks.useUpNext.mockImplementation((pageSize: number) => ({
		items: queue(pageSize),
		isLoading: false,
		isError: false,
	}));
});

describe("Home Up Next preview", () => {
	it("fills two rows of two on a wide screen", () => {
		const view = renderAt(812);
		expect(tileWidths(view)).toEqual([400, 400, 400, 400]);
		act(() => view.unmount());
	});

	it("keeps three stacked tiles on a phone", () => {
		const view = renderAt(380);
		expect(tileWidths(view)).toEqual(["100%", "100%", "100%"]);
		act(() => view.unmount());
	});

	it("keeps the phone layout when large text leaves no room for two columns", () => {
		mocks.fontScale = 1.5;
		const view = renderAt(812);
		expect(tileWidths(view)).toEqual(["100%", "100%", "100%"]);
		act(() => view.unmount());
	});

	it.each([
		[812, 4],
		[380, 3],
	])("loads as many placeholders as tiles at %i dp", (width, count) => {
		mocks.useUpNext.mockReturnValue({
			items: [],
			isLoading: true,
			isError: false,
		});
		const view = renderAt(width);
		expect(skeletons(view)).toHaveLength(count);
		act(() => view.unmount());
	});
});
