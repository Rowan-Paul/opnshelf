import { nowMs } from "@opnshelf/api/time";
import { useEffect, useRef } from "react";
import type {
	LayoutChangeEvent,
	ScrollViewInstance,
	ViewInstance,
} from "react-native";

/** Content above the section can load late, so keep it in place this long. */
const SETTLE_MS = 2500;
const GAP = 12;
/**
 * React Native renders twice after a sticky header's layout before the header
 * follows the scroll. A scroll that starts sooner leaves it off screen.
 */
const LAYOUT_QUIET_MS = 100;

/**
 * Scrolls a screen to one of its sections on arrival, as a URL hash does on the
 * Web App. Repeats while the content above settles, until the reader drags.
 *
 * The screen has a sticky header that would cover the section, so the first
 * scroll waits for its layout.
 */
export function useScrollToSection(enabled: boolean) {
	const scrollRef = useRef<ScrollViewInstance>(null);
	const sectionRef = useRef<ViewInstance>(null);
	const stickyHeight = useRef<number>(undefined);
	const settlesAt = useRef<number>(undefined);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);

	const scrollToSection = () => {
		const scroll = scrollRef.current;
		const section = sectionRef.current;
		const covered = stickyHeight.current;
		if (!scroll || !section || covered === undefined) return;
		section.measureLayout(scroll, (_x, y) => {
			scroll.scrollTo({ y: Math.max(0, y - covered - GAP), animated: true });
		});
	};

	const onLayoutChange = () => {
		if (!enabled) return;
		settlesAt.current ??= nowMs() + SETTLE_MS;
		if (nowMs() >= settlesAt.current) return;
		clearTimeout(timer.current);
		timer.current = setTimeout(scrollToSection, LAYOUT_QUIET_MS);
	};

	return {
		scrollRef,
		sectionRef,
		onContentSizeChange: onLayoutChange,
		onStickyHeaderLayout: ({ nativeEvent }: LayoutChangeEvent) => {
			stickyHeight.current = nativeEvent.layout.height;
			onLayoutChange();
		},
		onScrollBeginDrag: () => {
			settlesAt.current = 0;
			clearTimeout(timer.current);
		},
	};
}
