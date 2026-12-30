import { memo, useState } from "react";
import { ScrollView, useWindowDimensions, View } from "react-native";
import { MediaCard, type MediaCardItem } from "@/components/media/MediaCard";
import { TourAnchor } from "@/components/tour/WelcomeTour";
import { Text } from "@/components/ui/text";
import { useWideLayout } from "@/lib/use-wide-layout";

/** Matches `gap-4`. */
const CARD_GAP = 16;

/**
 * Horizontal rail mirroring SimilarMedia's SimilarRail. Renders nothing when
 * empty. Memoised: the screen re-renders each time its tab gains or loses focus.
 */
export const DiscoverRail = memo(function DiscoverRail({
	title,
	items,
	anchorFirstCard,
}: {
	title: string;
	items: MediaCardItem[];
	/** Marks the first poster as the Welcome Tour's long-press target. */
	anchorFirstCard?: boolean;
}) {
	const wide = useWideLayout();
	const { width } = useWindowDimensions();
	const cardWidth = wide ? 148 : 124;
	const cardStep = cardWidth + CARD_GAP;
	// How far the rail has asked for posters. Discover stacks many rails, and
	// most are never scrolled, so each starts with what fits plus one card.
	const [reach, setReach] = useState(0);
	const posterCount = Math.ceil(Math.max(reach, width) / cardStep) + 1;
	if (items.length === 0) return null;
	return (
		<View className="pt-1 pb-3">
			<Text className="mb-2 px-4 text-display-3 text-foreground">{title}</Text>
			{/* Horizontal ScrollView, not FlatList: these rails live inside a
			    vertical ScrollView, and nested VirtualizedLists mis-measure their
			    height (later rails get clipped). Every card is laid out; only the
			    posters wait. items-start: horizontal ScrollView content
			    defaults to cross-axis stretch, which collapses aspect-ratio cards
			    (see CircleFilterBar). */}
			<ScrollView
				horizontal
				showsHorizontalScrollIndicator={false}
				contentContainerClassName="items-start gap-4 px-4"
				scrollEventThrottle={64}
				onScroll={({ nativeEvent }) => {
					// One screen ahead, in whole screens so a swipe renders the
					// rail once rather than on every event.
					const screens = Math.ceil(nativeEvent.contentOffset.x / width);
					const next = (screens + 2) * width;
					if (screens > 0) setReach((current) => Math.max(current, next));
				}}
			>
				{items.map((item, cardIndex) => {
					const key = `${item.type}-${item.id}`;
					const deferPoster = cardIndex >= posterCount;
					return anchorFirstCard && cardIndex === 0 ? (
						<TourAnchor key={key} id="media-card" style={{ width: cardWidth }}>
							<MediaCard item={item} actions deferPoster={deferPoster} />
						</TourAnchor>
					) : (
						<View key={key} style={{ width: cardWidth }}>
							<MediaCard item={item} actions deferPoster={deferPoster} />
						</View>
					);
				})}
			</ScrollView>
		</View>
	);
});
