import {
	defaultReviewYear,
	type PublicUserProfileDto,
	yearInReviewPath,
} from "@opnshelf/api";
import { type Href, Link } from "expo-router";
import { CalendarDays, ChevronRight, Lock } from "lucide-react-native";
import type { Ref } from "react";
import { Pressable, ScrollView, View, type ViewInstance } from "react-native";
import { AchievementShelf } from "@/components/achievements/AchievementShelf";
import { shelfItemToCardItem } from "@/components/home/ShelfPreviewRow";
import { MediaCard, type MediaCardItem } from "@/components/media/MediaCard";
import { ProfileContentCard } from "@/components/profile/ProfileContentCard";
import { ProfileReviewRating } from "@/components/profile/ProfileReviewRating";
import type { ProfileTab } from "@/components/profile/ProfileTabBar";
import { StatsStrip } from "@/components/profile/StatsStrip";
import { ReviewBody } from "@/components/ReviewBody";
import { EmptyState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { mediaHref } from "@/lib/media-href";
import {
	useProfileLists,
	useProfileReviews,
	useProfileShelf,
} from "@/lib/use-public-profile";
import { useThemeColors } from "@/theme/colors";

const POSTER_W = 120;
/** Recent Movies and Episodes both use landscape art, as on the Web App. */
const BACKDROP_W = 220;

function ViewAll() {
	const colors = useThemeColors();
	return (
		<View className="flex-row items-center gap-1">
			<Text className="font-medium text-accent-text text-sm">View all</Text>
			<ChevronRight color={colors.accent} size={15} />
		</View>
	);
}

function SectionHeader({
	title,
	onPressAll,
	href,
}: {
	title: string;
	onPressAll?: () => void;
	/** When set, "View all" is a deep link instead of a callback. */
	href?: Href;
}) {
	return (
		<View className="mb-3 flex-row items-center justify-between">
			<View className="flex-row items-center gap-2">
				<Text className="text-display-3 text-foreground">{title}</Text>
			</View>
			{href ? (
				<Link href={href} asChild>
					<Pressable className="flex-row items-center gap-1">
						<ViewAll />
					</Pressable>
				</Link>
			) : onPressAll ? (
				<Pressable onPress={onPressAll} className="flex-row items-center gap-1">
					<ViewAll />
				</Pressable>
			) : null}
		</View>
	);
}

/** A poster plus the profile owner's Watch count for it, when known. */
type PosterRowItem = { card: MediaCardItem; watchCount?: number };

function PosterRow({
	items,
	emptyText,
	width = POSTER_W,
}: {
	items: PosterRowItem[];
	emptyText: string;
	/** Card width; landscape episode rows pass a wider one. */
	width?: number;
}) {
	if (items.length === 0) {
		return (
			<View className="items-center rounded-xl border border-border bg-card p-6">
				<Text className="text-muted-foreground text-sm">{emptyText}</Text>
			</View>
		);
	}
	return (
		<ScrollView horizontal showsHorizontalScrollIndicator={false}>
			<View className="flex-row gap-3">
				{items.map(({ card, watchCount }, index) => (
					<View
						// biome-ignore lint/suspicious/noArrayIndexKey: rewatches share a media key in this static, non-reordering row, so index disambiguates
						key={`${card.type}-${card.id}-${card.episode?.seasonNumber ?? ""}-${card.episode?.episodeNumber ?? ""}-${index}`}
						style={{ width }}
					>
						<MediaCard item={card} actions watchCount={watchCount} />
					</View>
				))}
			</View>
		</ScrollView>
	);
}

/**
 * Overview tab: stats strip, recent movies + episodes rows, watchlist /
 * favorites previews, and recent reviews — mirroring the web profile overview.
 * `onNavigate` switches the parent screen to a deeper tab on "View all".
 */
export function OverviewTab({
	profile,
	canReadWatches,
	userDid,
	isOwner,
	openAchievement,
	onCloseAchievement,
	achievementsRef,
	onNavigate,
}: {
	profile: PublicUserProfileDto | undefined;
	canReadWatches: boolean;
	userDid: string;
	isOwner: boolean;
	/** Tier key from a shared link. */
	openAchievement?: string;
	onCloseAchievement: () => void;
	achievementsRef?: Ref<ViewInstance>;
	onNavigate: (tab: ProfileTab, shelfType?: "movie" | "episode") => void;
}) {
	const _colors = useThemeColors();
	// Both rows read the shelf endpoint rather than the dedicated recent-movies /
	// recent-episodes ones: its DTO carries the episode title and the profile
	// owner's Watch counts, so these posters badge like the Shelf tab does.
	const movies = useProfileShelf(canReadWatches ? userDid : "", {
		type: "movie",
		pageSize: 10,
	});
	const episodes = useProfileShelf(canReadWatches ? userDid : "", {
		type: "episode",
		pageSize: 10,
	});
	const lists = useProfileLists(userDid);
	const reviews = useProfileReviews(userDid, undefined, 4);

	const movieItems: PosterRowItem[] = (movies.data?.items ?? [])
		.slice(0, 10)
		.map((item) => ({
			card: shelfItemToCardItem(item, "backdrop"),
			watchCount: item.watchCount,
		}));

	const episodeItems: PosterRowItem[] = (episodes.data?.items ?? [])
		.slice(0, 10)
		.map((item) => ({
			card: shelfItemToCardItem(item, "backdrop"),
			watchCount: item.watchCount,
		}));

	const watchlist = lists.data?.find((l) => l.slug === "watchlist");
	const favorites = lists.data?.find((l) => l.slug === "favorites");

	const reviewItems = reviews.data?.items ?? [];

	// A Private Shelf still shows the ones for Reviews and Ratings.
	const achievementShelf = profile && (
		<AchievementShelf
			ref={achievementsRef}
			handle={profile.handle}
			did={profile.did}
			isOwner={isOwner}
			openTier={openAchievement}
			onClose={onCloseAchievement}
		/>
	);

	return (
		<View className="gap-6 px-4 pt-4 pb-12">
			{canReadWatches ? (
				<>
					<StatsStrip
						activity={profile?.activityLast30Days}
						mostWatchedShow={profile?.mostWatchedShow ?? null}
						watchedThisMonth={profile?.watchedThisMonth ?? 0}
						watchStreak={profile?.watchStreak ?? 0}
						reviewsCount={profile?.reviewsCount ?? 0}
						isLoading={!profile}
					/>
					{profile ? <YearInReviewLink handle={profile.handle} /> : null}

					{achievementShelf}

					<View>
						<SectionHeader
							title="Recent Movies"
							onPressAll={() => onNavigate("shelf", "movie")}
						/>
						<PosterRow
							items={movieItems}
							emptyText="No movies watched yet."
							width={BACKDROP_W}
						/>
					</View>

					<View>
						<SectionHeader
							title="Recent Episodes"
							onPressAll={() => onNavigate("shelf", "episode")}
						/>
						<PosterRow
							items={episodeItems}
							emptyText="No episodes watched yet."
							width={BACKDROP_W}
						/>
					</View>
				</>
			) : (
				<>
					<EmptyState
						variant="card"
						icon={Lock}
						message="Watches are private."
					/>
					{achievementShelf}
				</>
			)}
			<ListPreview
				title="Watchlist"
				list={watchlist}
				emptyText="Nothing on watchlist"
				onPressAll={() => onNavigate("lists")}
			/>
			<ListPreview
				title="Favorites"
				list={favorites}
				emptyText="Nothing on favorites"
				onPressAll={() => onNavigate("lists")}
			/>

			<View>
				<SectionHeader
					title="Recent Reviews"
					onPressAll={() => onNavigate("reviews")}
				/>
				{reviewItems.length === 0 ? (
					<View className="items-center rounded-xl border border-border bg-card p-6">
						<Text className="text-muted-foreground text-sm">
							No reviews yet.
						</Text>
					</View>
				) : (
					<View className="gap-3">
						{reviewItems.map((review) => (
							<ProfileContentCard
								key={review.id}
								posterUrl={
									review.posterPath
										? `https://image.tmdb.org/t/p/w300${review.posterPath}`
										: undefined
								}
								href={mediaHref({ ...review, reviewId: review.id })}
								title={review.mediaLabel || "Unknown"}
								meta={review.reviewTitle}
								headerRight={
									<ProfileReviewRating authorRating={review.authorRating} />
								}
							>
								{review.markdown ? (
									<ReviewBody
										markdown={review.markdown}
										href={
											profile?.handle
												? (`/reviews/${profile.handle}/${review.rkey}` as Href)
												: undefined
										}
									/>
								) : null}
							</ProfileContentCard>
						))}
					</View>
				)}
			</View>
		</View>
	);
}

function YearInReviewLink({ handle }: { handle: string }) {
	const colors = useThemeColors();
	const year = defaultReviewYear();
	return (
		<Link href={yearInReviewPath(handle, year) as Href} asChild>
			<Pressable
				accessibilityRole="link"
				className="flex-row items-center gap-3 rounded-xl border border-border bg-card p-4 active:opacity-80"
			>
				<CalendarDays color={colors.accent} size={20} />
				<View className="flex-1">
					<Text className="font-semibold">{year} in Review</Text>
					<Text className="text-muted-foreground text-sm">
						Top titles, streaks and the year month by month
					</Text>
				</View>
				<ChevronRight color={colors.mutedForeground} size={16} />
			</Pressable>
		</Link>
	);
}

function ListPreview({
	title,
	list,
	emptyText,
	onPressAll,
}: {
	title: string;
	list?: { slug: string; itemCount: number };
	emptyText: string;
	onPressAll: () => void;
}) {
	const colors = useThemeColors();
	// Reuse the lists list-summary; the overview doesn't fetch items per list to
	// keep the request count down — it links straight into the Lists tab.
	const count = list?.itemCount ?? 0;
	return (
		<View>
			<SectionHeader title={title} onPressAll={list ? onPressAll : undefined} />
			{!list || count === 0 ? (
				<View className="items-center rounded-xl border border-border bg-card p-6">
					<Text className="text-muted-foreground text-sm">{emptyText}</Text>
				</View>
			) : (
				<Pressable
					onPress={onPressAll}
					className="flex-row items-center justify-between rounded-xl border border-border bg-card p-4"
				>
					<Text className="font-medium text-foreground text-sm">
						{count} item{count === 1 ? "" : "s"}
					</Text>
					<ChevronRight color={colors.mutedForeground} size={18} />
				</Pressable>
			)}
		</View>
	);
}
