import { nowMs } from "@opnshelf/api/time";
import { useRef } from "react";
import type { ScrollViewInstance, ViewInstance } from "react-native";

/** Content above the section can load late, so keep it in place this long. */
const SETTLE_MS = 2500;
const GAP = 12;

/**
 * Scrolls a screen to one of its sections on arrival, as a URL hash does on the
 * Web App. Repeats while the content above settles, until the reader drags.
 */
export function useScrollToSection(enabled: boolean) {
	const scrollRef = useRef<ScrollViewInstance>(null);
	const sectionRef = useRef<ViewInstance>(null);
	const stickyHeight = useRef(0);
	const settlesAt = useRef<number>(undefined);

	return {
		scrollRef,
		sectionRef,
		/** Height of a sticky header that would otherwise cover the section. */
		stickyHeight,
		onContentSizeChange: () => {
			const scroll = scrollRef.current;
			const section = sectionRef.current;
			if (!enabled || !scroll || !section) return;
			settlesAt.current ??= nowMs() + SETTLE_MS;
			if (nowMs() >= settlesAt.current) return;
			section.measureLayout(scroll, (_x, y) => {
				scroll.scrollTo({
					y: Math.max(0, y - stickyHeight.current - GAP),
					animated: true,
				});
			});
		},
		onScrollBeginDrag: () => {
			settlesAt.current = 0;
		},
	};
}
