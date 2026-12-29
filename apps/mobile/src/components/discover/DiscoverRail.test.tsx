import type { PropsWithChildren } from "react";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { DiscoverRail } from "./DiscoverRail";

function host(name: string) {
	return ({ children, ...props }: PropsWithChildren) =>
		createElement(name, props, children);
}
vi.mock("react-native", () => ({
	ScrollView: host("ScrollView"),
	View: host("View"),
	useWindowDimensions: () => ({ width: 402 }),
}));
vi.mock("@/components/media/MediaCard", () => ({ MediaCard: host("Card") }));
vi.mock("@/components/tour/WelcomeTour", () => ({ TourAnchor: host("View") }));
vi.mock("@/components/ui/text", () => ({ Text: host("Text") }));
vi.mock("@/lib/use-wide-layout", () => ({ useWideLayout: () => false }));

const items = Array.from({ length: 20 }, (_, id) => ({
	id,
	type: "movie" as const,
	title: `Movie ${id}`,
}));
const node = (view: ReactTestRenderer, name: string) =>
	view.root.findAll((n) => (n.type as unknown) === name);
const loaded = (view: ReactTestRenderer) =>
	node(view, "Card").filter((card) => !card.props.deferPoster).length;
const scrollTo = (view: ReactTestRenderer, x: number) =>
	act(() =>
		node(view, "ScrollView")[0].props.onScroll({
			nativeEvent: { contentOffset: { x } },
		}),
	);

it("loads posters only as far as the rail was scrolled", () => {
	let view!: ReactTestRenderer;
	act(() => {
		view = create(<DiscoverRail title="Trending" items={items} />);
	});
	// Every card keeps its place, so the rail's width and titles are complete.
	expect(node(view, "Card")).toHaveLength(20);
	expect(loaded(view)).toBe(4);

	// The bounce at the start asks for nothing.
	scrollTo(view, -30);
	expect(loaded(view)).toBe(4);

	scrollTo(view, 20);
	expect(loaded(view)).toBe(10);
	scrollTo(view, 2400);
	expect(loaded(view)).toBe(20);
	scrollTo(view, 0);
	expect(loaded(view)).toBe(20);
});
