import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getScrollRestorationKey } from "#/lib/scroll-restoration";

export const BATCH_SIZE = 60;

/**
 * How far each history entry was expanded. Kept under the router's scroll
 * restoration key, so Back finds a page as tall as the one the reader left.
 * Only effects write to it, so on the server it stays empty.
 */
const expandedCounts = new Map<string, number>();

/**
 * Splits items at every BATCH_SIZE-th position of the whole page. `offset` is
 * where these items start on it. A batch keeps the same items when a later one
 * is added, so whatever is fetched per batch stays valid.
 */
export function toBatches<T>(items: T[], offset = 0): T[][] {
	const batches: T[][] = [];
	let start = 0;
	while (start < items.length) {
		const end = start + BATCH_SIZE - ((offset + start) % BATCH_SIZE);
		batches.push(items.slice(start, end));
		start = end;
	}
	return batches;
}

/**
 * Shows the first batch of an already loaded list, and one more per
 * `loadMore()`. A change of `view` (search, filter, sort) starts over.
 *
 * Put `containerRef` around the cards: when the last batch arrives the button
 * is gone, and focus moves to the first new card instead of to the body.
 */
export function useVisibleBatches<T>(items: T[], view: string) {
	const location = useLocation();
	const containerRef = useRef<HTMLDivElement>(null);

	const key = getScrollRestorationKey(location);
	const { pathname } = location;
	const startAt = (entry: string) => expandedCounts.get(entry) ?? BATCH_SIZE;

	const [state, setState] = useState(() => ({
		view,
		key,
		pathname,
		count: startAt(key),
	}));
	let { count } = state;
	const viewChanged = state.view !== view;
	// Another history entry of this same page. On the way to a different page
	// the location changes first; the cards on screen then stay as they are.
	const entryChanged =
		state.key !== key && (viewChanged || state.pathname === pathname);
	if (viewChanged || entryChanged) {
		count = entryChanged ? startAt(key) : BATCH_SIZE;
		setState({ view, key, pathname, count });
	}

	useEffect(() => {
		if (state.count > BATCH_SIZE) expandedCounts.set(state.key, state.count);
		else expandedCounts.delete(state.key);
	}, [state.key, state.count]);

	const loadMore = () => {
		flushSync(() =>
			setState((current) => ({
				...current,
				count: current.count + BATCH_SIZE,
			})),
		);
		if (count + BATCH_SIZE >= items.length) {
			containerRef.current
				?.querySelectorAll("article")
				[count]?.querySelector("a")
				?.focus({ preventScroll: true });
		}
	};

	return {
		visibleItems: items.slice(0, count),
		hasMore: count < items.length,
		loadMore,
		containerRef,
	};
}
