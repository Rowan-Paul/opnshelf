import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useScrollToSection } from "./use-scroll-to-section";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(enabled: boolean) {
	let hook!: ReturnType<typeof useScrollToSection>;
	function Screen() {
		hook = useScrollToSection(enabled);
		return null;
	}
	act(() => void create(<Screen />));
	const scrollTo = vi.fn();
	let y = 400;
	hook.scrollRef.current = { scrollTo } as never;
	hook.sectionRef.current = {
		measureLayout: (_: unknown, done: (x: number, y: number) => void) =>
			done(0, y),
	} as never;
	return {
		hook,
		scrollTo,
		layoutSticky: () =>
			hook.onStickyHeaderLayout({
				nativeEvent: { layout: { height: 48 } },
			} as never),
		moveSection: (next: number) => {
			y = next;
		},
	};
}

it("puts the section below the sticky header and follows late content", () => {
	const { hook, scrollTo, layoutSticky, moveSection } = setup(true);
	// React Native reports the content size before the header inside it.
	hook.onContentSizeChange();
	layoutSticky();
	expect(scrollTo).not.toHaveBeenCalled();
	vi.advanceTimersByTime(100);
	expect(scrollTo.mock.calls).toEqual([[{ y: 340, animated: true }]]);
	moveSection(500);
	hook.onContentSizeChange();
	vi.advanceTimersByTime(100);
	expect(scrollTo).toHaveBeenLastCalledWith({ y: 440, animated: true });
	vi.advanceTimersByTime(3000);
	hook.onContentSizeChange();
	vi.advanceTimersByTime(100);
	expect(scrollTo).toHaveBeenCalledTimes(2);
});

it("never scrolls before the sticky header is measured", () => {
	const { hook, scrollTo } = setup(true);
	hook.onContentSizeChange();
	vi.advanceTimersByTime(100);
	expect(scrollTo).not.toHaveBeenCalled();
});

it("leaves the position alone once the reader drags", () => {
	const { hook, scrollTo, layoutSticky } = setup(true);
	layoutSticky();
	hook.onScrollBeginDrag();
	hook.onContentSizeChange();
	vi.advanceTimersByTime(100);
	expect(scrollTo).not.toHaveBeenCalled();
});

it("does nothing without a section to open", () => {
	const { hook, scrollTo, layoutSticky } = setup(false);
	layoutSticky();
	hook.onContentSizeChange();
	vi.advanceTimersByTime(100);
	expect(scrollTo).not.toHaveBeenCalled();
});
