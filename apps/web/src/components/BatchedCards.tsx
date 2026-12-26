import { type ReactNode, useMemo } from "react";
import { ShowProgressProvider, useShowProgressBatches } from "#/lib/hooks";
import { toBatches } from "#/lib/hooks/useVisibleBatches";

interface BatchedCardsProps<T> {
	items: T[];
	/** How many items the page shows before these. */
	offset?: number;
	/** The show whose progress this card displays, if any. */
	getShowId: (item: T) => string | undefined;
	children: (item: T) => ReactNode;
}

/**
 * The cards of a page that grows with "Load more", with Show progress fetched
 * per batch. Cards are direct siblings rather than children of their batch:
 * removing an item moves one card per later batch to the previous batch, and
 * React would rebuild a card that changes parent, closing its open dialog.
 */
export function BatchedCards<T extends { id: string }>({
	items,
	offset = 0,
	getShowId,
	children: renderCard,
}: BatchedCardsProps<T>) {
	const batches = toBatches(items, offset);
	const progress = useShowProgressBatches(
		batches.map((batch) => batch.flatMap((item) => getShowId(item) ?? [])),
	);
	// The same elements while only progress changes, so React re-renders just
	// the cards of the batch it belongs to.
	const cards = useMemo(
		() => new Map(items.map((item) => [item.id, renderCard(item)])),
		[items, renderCard],
	);

	return batches.flatMap((batch, index) =>
		batch.map((item) => (
			<ShowProgressProvider key={item.id} value={progress[index]}>
				{cards.get(item.id)}
			</ShowProgressProvider>
		)),
	);
}
