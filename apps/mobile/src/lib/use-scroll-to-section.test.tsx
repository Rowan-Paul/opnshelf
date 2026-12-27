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
	hook.stickyHeight.current = 48;
	return {
		hook,
		scrollTo,
		moveSection: (next: number) => {
			y = next;
		},
	};
}

it("puts the section below the sticky header and follows late content", () => {
	const { hook, scrollTo, moveSection } = setup(true);
	hook.onContentSizeChange();
	expect(scrollTo).toHaveBeenLastCalledWith({ y: 340, animated: true });
	moveSection(500);
	hook.onContentSizeChange();
	expect(scrollTo).toHaveBeenLastCalledWith({ y: 440, animated: true });
	vi.advanceTimersByTime(3000);
	hook.onContentSizeChange();
	expect(scrollTo).toHaveBeenCalledTimes(2);
});

it("leaves the position alone once the reader drags", () => {
	const { hook, scrollTo } = setup(true);
	hook.onContentSizeChange();
	hook.onScrollBeginDrag();
	hook.onContentSizeChange();
	expect(scrollTo).toHaveBeenCalledTimes(1);
});

it("does nothing without a section to open", () => {
	const { hook, scrollTo } = setup(false);
	hook.onContentSizeChange();
	expect(scrollTo).not.toHaveBeenCalled();
});
