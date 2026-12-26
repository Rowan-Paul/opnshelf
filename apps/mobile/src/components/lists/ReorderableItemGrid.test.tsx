import type { MediaInListDto } from "@opnshelf/api";
import type { ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { ReorderableItemGrid } from "./ReorderableItemGrid";

const mocks = vi.hoisted(() => ({ enabled: [] as boolean[] }));

vi.mock("react-native", () => ({
	Pressable: "pressable",
	ScrollView: "scroll",
	View: "view",
}));
vi.mock("react-native-gesture-handler", () => {
	const pan = new Proxy(
		{},
		{
			get: (_, method) => (argument: boolean) => {
				if (method === "enabled") mocks.enabled.push(argument);
				return pan;
			},
		},
	);
	return {
		Gesture: { Pan: () => pan },
		GestureDetector: ({ children }: { children: ReactNode }) => children,
	};
});
vi.mock("react-native-reanimated", () => ({
	default: { View: "cell" },
	runOnJS: (fn: unknown) => fn,
	useAnimatedStyle: () => ({}),
	useSharedValue: (value: number) => ({ value }),
	withSpring: (value: number) => value,
}));
vi.mock("lucide-react-native", () => ({
	ChevronLeft: "icon",
	ChevronRight: "icon",
	GripVertical: "icon",
}));
vi.mock("@/components/media/PosterImage", () => ({ PosterImage: "poster" }));
vi.mock("@/components/ui/text", () => ({ Text: "text" }));
vi.mock("@/lib/list-media", () => ({
	listItemToMediaCardItem: (item: { id: string }) => ({ title: item.id }),
}));
vi.mock("@/lib/tmdb", () => ({ posterUrl: () => null }));

const COLUMNS = 3;
const SCREEN = 800;
/** 120 wide: (120 - 8) * 1.5 + 52. */
const ROW = 220;

let view: ReactTestRenderer;
afterEach(() => act(() => view.unmount()));

const find = (type: string) => view.root.findAllByType(type as never);
const labels = () =>
	find("pressable").map((node) => node.props.accessibilityLabel as string);
const scrollTo = (y: number) =>
	act(() =>
		find("scroll")[0].props.onScroll({
			nativeEvent: { contentOffset: { y } },
		}),
	);

function open(count: number, onReorder = vi.fn(), disabled = false) {
	const items = Array.from({ length: count }, (_, index) => ({
		id: `item ${index + 1}`,
	})) as MediaInListDto[];
	act(() => {
		view = create(
			<ReorderableItemGrid
				items={items}
				columns={COLUMNS}
				onReorder={onReorder}
				disabled={disabled}
			/>,
		);
	});
	const layout = (node: string, size: object) =>
		act(() => find(node)[0].props.onLayout({ nativeEvent: { layout: size } }));
	layout("scroll", { height: SCREEN });
	layout("view", { width: 360, y: 50 });
	return onReorder;
}

it("mounts only the rows near the screen of a very long List", () => {
	open(3600);

	expect(find("cell").length).toBeGreaterThan(9);
	expect(find("cell").length).toBeLessThan(60);
	expect(find("view")[0].props.style.height).toBe(1200 * ROW);
});

it("follows the scroll, and moves the item at its place in the whole List", () => {
	const onReorder = open(3600);

	scrollTo(600 * ROW);

	expect(find("cell").length).toBeLessThan(60);
	expect(labels()).toContain("Move item 1801 later");
	expect(labels()).not.toContain("Move item 1 later");
	act(() =>
		find("pressable")
			.find((n) => n.props.accessibilityLabel === "Move item 1801 later")
			?.props.onPress(),
	);
	expect(onReorder).toHaveBeenCalledWith(1800, 1801);
});

it("still draws the visible rows after the screen is resized deep in the List", () => {
	open(3600);
	scrollTo(600 * ROW);
	act(() =>
		find("scroll")[0].props.onLayout({
			nativeEvent: { layout: { height: SCREEN / 2 } },
		}),
	);
	expect(labels()).toContain("Move item 1801 later");
});

it("offers no moves while disabled", () => {
	open(9, vi.fn(), true);
	expect(find("pressable").every((node) => node.props.disabled)).toBe(true);
	expect(mocks.enabled.at(-1)).toBe(false);
});

it("shows the last item at the end", () => {
	open(3600);
	scrollTo(1200 * ROW - SCREEN);
	expect(labels()).toContain("Move item 3600 earlier");
});
