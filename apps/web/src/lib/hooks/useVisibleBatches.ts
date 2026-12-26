import {
	useElementScrollRestoration,
	useLocation,
} from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { getScrollRestorationKey } from "#/lib/scroll-restoration";

export const BATCH_SIZE = 60;

const STORAGE_KEY = "opnshelf-expanded-counts";

/**
 * How far each history entry was expanded. Kept under the router's scroll
 * restoration key, so Back finds a page as tall as the one the reader left.
 * Session storage carries it across a reload, like the router's own scroll
 * positions. Only effects write to it, so on the server it stays empty.
 */
const expandedCounts = new Map<string, number>();
let storedCountsRead = false;

/** Reads the stored counts once per document; true when this call did. */
function readStoredCounts() {
	if (storedCountsRead) return false;
	storedCountsRead = true;
	try {
		const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
		for (const [entry, count] of Object.entries(stored ?? {}))
			if (Number.isSafeInteger(count) && Number(count) > BATCH_SIZE)
				expandedCounts.set(entry, Number(count));
	} catch {
		// Blocked or unreadable storage: a reload starts over at one batch.
	}
	return true;
}

function setExpandedCount(entry: string, count: number) {
	if ((expandedCounts.get(entry) ?? BATCH_SIZE) === count) return;
	if (count > BATCH_SIZE) expandedCounts.set(entry, count);
	else expandedCounts.delete(entry);
	try {
		sessionStorage.setItem(
			STORAGE_KEY,
			JSON.stringify(Object.fromEntries(expandedCounts)),
		);
	} catch {
		// Back still works from memory.
	}
}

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

	const [state, setState] = useState<{
		view: string;
		key: string;
		pathname: string;
		count: number;
		scrollTo?: { scrollX: number; scrollY: number };
	}>(() => ({ view, key, pathname, count: startAt(key) }));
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

	const savedScroll = useElementScrollRestoration({
		getElement: () => window,
		getKey: getScrollRestorationKey,
	});

	// Not during render: the server sent one batch, and hydration has to match
	// it. A layout effect still expands the page before the browser paints.
	useLayoutEffect(() => {
		if (!readStoredCounts()) return;
		const stored = expandedCounts.get(key);
		if (!stored) return;
		setState((current) => ({
			...current,
			count: stored,
			scrollTo: savedScroll,
		}));
	}, [key, savedScroll]);

	// After a reload the router restores the scroll position while the page is
	// still one batch tall, or waiting for its items, and stops short of it.
	const hasItems = items.length > 0;
	useLayoutEffect(() => {
		if (state.scrollTo && hasItems)
			window.scrollTo(state.scrollTo.scrollX, state.scrollTo.scrollY);
	}, [state.scrollTo, hasItems]);

	useEffect(() => {
		setExpandedCount(state.key, state.count);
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
