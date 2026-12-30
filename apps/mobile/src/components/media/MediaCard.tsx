import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { type Href, Link, router } from "expo-router";
import { Check, Plus, Star, X } from "lucide-react-native";
import { memo, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { NoteEditorSheet } from "@/components/detail/NoteEditorSheet";
import { RatingSheet } from "@/components/detail/RatingSheet";
import { AddToListSheet } from "@/components/lists/AddToListSheet";
import { MediaQuickActionsSheet } from "@/components/media/MediaQuickActionsSheet";
import { PosterImage } from "@/components/media/PosterImage";
import { PosterProgress } from "@/components/media/poster-progress";
import { WatchCountBadge } from "@/components/media/WatchCountBadge";
import { useDialog } from "@/components/ui/dialog";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { movieHref, showHref } from "@/lib/media-href";
import { posthog } from "@/lib/posthog";
import { backdropUrl, posterUrl } from "@/lib/tmdb";
import { useConfirmRemoveWatches } from "@/lib/use-confirm-remove-watches";
import { useListMembership } from "@/lib/use-lists";
import { useNote } from "@/lib/use-note";
import { useOwnedState } from "@/lib/use-owned-state";
import { useRetryShowProgress } from "@/lib/use-retry-show-progress";
import { useReview } from "@/lib/use-review";
import {
	findShowProgress,
	useShowProgressForShow,
} from "@/lib/use-show-progress";
import { useWatchActions } from "@/lib/use-watch-actions";
import { useWatchStatus } from "@/lib/use-watch-status";
import { useThemeColors } from "@/theme/colors";

export type MediaCardItem = {
	id: number;
	type: "movie" | "show";
	title: string;
	posterPath?: string | null;
	year?: string;
	rating?: number;
	/**
	 * Optional override for the detail route. Defaults to the movie/show route
	 * derived from `type` + `id`; callers pass this to deep-link episodes shown
	 * with their parent show's poster straight to the episode page.
	 */
	href?: Href;
	/**
	 * Present when this card represents a watched episode (shown with its parent
	 * show's poster). Drives the episode label line and scopes the action layer
	 * to the single episode rather than the whole show. `id`/`type` stay
	 * show-based so the route base and the show-keyed data hooks still resolve.
	 */
	episode?: {
		seasonNumber: number;
		episodeNumber: number;
		showTitle: string;
		episodeTitle?: string;
	};
	/**
	 * Present when this card stands for one Season of the show in `id`. Scopes
	 * its progress and every action to that Season.
	 */
	seasonNumber?: number;
	/**
	 * An episode or Season whose numbers the API left out. `id` is its show's, so
	 * the card offers no actions and no progress: both would be the show's.
	 */
	isIncomplete?: boolean;
	/**
	 * Free-form label line replacing the year/rating row (e.g. "Season 2" for
	 * season-scoped list entries). Ignored when `episode` is set.
	 */
	label?: string;
	/** Full watch timestamp shown by the dated Shelf timeline. */
	timestamp?: string;
	/**
	 * `backdrop` renders a 16:9 image (the episode still, else the backdrop)
	 * instead of the poster, matching the Web App's Your Shelf cards: rows of
	 * episodes from one show otherwise repeat the same poster.
	 */
	layout?: "poster" | "backdrop";
	/** Landscape image for `layout: "backdrop"`. Falls back to the poster. */
	backdropPath?: string | null;
};

/**
 * Poster card for grid/list rendering of movies and shows. Props-driven so
 * search, discover, and future shelf screens can all reuse it. Wraps an
 * Expo Router `Link` to the matching detail route.
 *
 * Pass `actions` to opt into the inline quick-action layer (a corner watched
 * toggle for movies + a long-press quick-actions sheet). It's off by default so
 * the many read-only grid usages are visually and behaviourally unchanged; the
 * action wiring (and its data hooks) only mount when a screen opts in.
 *
 * Memoised because rows re-render for reasons a poster does not show, such as
 * their tab gaining focus. It only skips when the caller keeps `item` and any
 * callback stable.
 */
export const MediaCard = memo(function MediaCard({
	item,
	actions = false,
	watchCount,
	isWatched,
	onRemove,
	isRemoving,
	deferPoster,
}: {
	item: MediaCardItem;
	actions?: boolean;
	/** Viewer-relative Watches represented by this card. */
	watchCount?: number;
	/** Static watched state for read-only poster collections such as Shelf. */
	isWatched?: boolean;
	onRemove?: () => void;
	/** Spins the remove button while this card's removal is in flight. */
	isRemoving?: boolean;
	/** Leaves the image out until the card is close to the screen. */
	deferPoster?: boolean;
}) {
	if (actions && !item.isIncomplete)
		return (
			<MediaCardWithActions
				item={item}
				watchCount={watchCount}
				deferPoster={deferPoster}
			/>
		);
	if (item.type === "show" && !item.episode && !item.isIncomplete) {
		return (
			<ReadOnlyShowMediaCard
				item={item}
				watchCount={watchCount}
				isWatched={isWatched}
				onRemove={onRemove}
				isRemoving={isRemoving}
				deferPoster={deferPoster}
			/>
		);
	}
	return (
		<MediaCardBase
			item={item}
			overlay={
				isWatched ? (
					<WatchCountBadge
						watchCount={watchCount}
						className={`absolute top-1.5 right-1.5 h-7 ${watchCount && watchCount > 1 ? "" : "w-7"}`}
					/>
				) : undefined
			}
			onRemove={onRemove}
			isRemoving={isRemoving}
			deferPoster={deferPoster}
		/>
	);
});

function ReadOnlyShowMediaCard({
	item,
	watchCount,
	isWatched,
	onRemove,
	isRemoving,
	deferPoster,
}: {
	item: MediaCardItem;
	watchCount?: number;
	isWatched?: boolean;
	onRemove?: () => void;
	isRemoving?: boolean;
	deferPoster?: boolean;
}) {
	const progressQuery = useShowProgressForShow(item.id);
	const progress = findShowProgress(progressQuery.data, item.id);
	const availableProgress =
		progress?.state !== "unavailable" && (progress?.episodesTotal ?? 0) > 0
			? progress
			: undefined;

	return (
		<MediaCardBase
			item={item}
			overlay={
				isWatched ? (
					<WatchCountBadge
						watchCount={watchCount}
						className={`absolute top-1.5 right-1.5 h-7 ${watchCount && watchCount > 1 ? "" : "w-7"}`}
					/>
				) : undefined
			}
			progress={availableProgress}
			isProgressLoading={progressQuery.isLoading}
			onRemove={onRemove}
			isRemoving={isRemoving}
			deferPoster={deferPoster}
		/>
	);
}

const href = (item: MediaCardItem): Href =>
	item.href ??
	(item.type === "movie"
		? movieHref(item.id, item.title)
		: showHref(item.id, item.title));

/** Read-only poster card: poster + title/year/rating, linking to detail. */
function MediaCardBase({
	item,
	overlay,
	progress,
	isProgressLoading,
	onLongPress,
	onRemove,
	isRemoving,
	deferPoster,
}: {
	item: MediaCardItem;
	/** Optional corner overlay rendered on top of the poster. */
	overlay?: React.ReactNode;
	/** Viewer episode completion rendered along the poster's bottom edge. */
	progress?: {
		episodesWatched: number;
		episodesTotal: number;
		percentage?: number;
	};
	isProgressLoading?: boolean;
	onLongPress?: () => void;
	onRemove?: () => void;
	isRemoving?: boolean;
	deferPoster?: boolean;
}) {
	return (
		<Link href={href(item)} asChild>
			<Pressable
				className="flex-1"
				onPress={() =>
					posthog?.capture("discover_item_opened", {
						surface: "media_card",
						result_type: item.type,
					})
				}
				onLongPress={onLongPress}
				delayLongPress={300}
			>
				<View className="overflow-hidden rounded-lg border border-border bg-card">
					{item.layout === "backdrop" ? (
						<>
							<PosterImage
								url={
									backdropUrl(item.backdropPath) ?? posterUrl(item.posterPath)
								}
								className="aspect-video w-full"
								defer={deferPoster}
							/>
							<BackdropCaption item={item} />
						</>
					) : (
						<PosterImage
							url={posterUrl(item.posterPath)}
							className="aspect-2/3 w-full"
							defer={deferPoster}
						/>
					)}
					{overlay}
					<PosterProgress
						progress={progress}
						label="Show progress"
						isLoading={isProgressLoading}
					/>
					{onRemove ? (
						<Pressable
							hitSlop={8}
							onPress={(event) => {
								event.stopPropagation();
								onRemove();
							}}
							disabled={isRemoving}
							className="absolute top-1.5 left-1.5 size-7 items-center justify-center rounded-full bg-black/70"
							accessibilityLabel="Remove this watch"
							accessibilityState={{ busy: isRemoving }}
						>
							{isRemoving ? (
								<ActivityIndicator size="small" color="#ffffff" />
							) : (
								<X color="#ffffff" size={15} />
							)}
						</Pressable>
					) : null}
				</View>
				{item.layout === "backdrop" ? null : <PosterCaption item={item} />}
			</Pressable>
		</Link>
	);
}

/**
 * Title, label and date written over a backdrop card's image, the way the Web
 * App's landscape cards and the Home Up Next tiles do.
 */
function BackdropCaption({ item }: { item: MediaCardItem }) {
	const subtitle = item.episode
		? `${item.episode.showTitle} • S${item.episode.seasonNumber}E${item.episode.episodeNumber}`
		: (item.label ?? item.year);
	return (
		<>
			<LinearGradient
				colors={["transparent", "rgba(0,0,0,0.85)"]}
				style={{ position: "absolute", inset: 0 }}
				pointerEvents="none"
			/>
			<View
				className="absolute right-0 bottom-0 left-0 gap-0.5 p-3"
				pointerEvents="none"
			>
				<Text className="font-semibold text-sm text-white" numberOfLines={1}>
					{item.title}
				</Text>
				{subtitle ? (
					<Text className="text-white/80 text-xs" numberOfLines={1}>
						{subtitle}
					</Text>
				) : null}
				{item.timestamp ? (
					<Text className="text-white/70 text-xs" numberOfLines={1}>
						{item.timestamp}
					</Text>
				) : null}
			</View>
		</>
	);
}

/** Title, label and date under a poster card. */
function PosterCaption({ item }: { item: MediaCardItem }) {
	const colors = useThemeColors();
	return (
		<>
			{item.timestamp ? (
				<Text
					selectable
					className="mt-2 text-muted-foreground text-xs"
					numberOfLines={2}
				>
					{item.timestamp}
				</Text>
			) : null}
			<Text
				className={`${item.timestamp ? "mt-0.5" : "mt-2"} font-medium text-foreground text-sm leading-5`}
				// Posters reserve two lines so a row's labels line up.
				style={{ minHeight: 40 }}
				numberOfLines={2}
			>
				{item.title}
			</Text>
			{item.episode ? (
				// Episode label: "S1E2 · Show", trimmed to just "S1E2" when the
				// title line already shows the show (i.e. no episode title).
				<Text
					className="mt-0.5 text-muted-foreground text-xs"
					numberOfLines={1}
				>
					{`S${item.episode.seasonNumber}E${item.episode.episodeNumber}`}
					{item.title !== item.episode.showTitle
						? ` · ${item.episode.showTitle}`
						: ""}
				</Text>
			) : item.label ? (
				<Text
					className="mt-0.5 text-muted-foreground text-xs"
					numberOfLines={1}
				>
					{item.label}
				</Text>
			) : (
				<View className="mt-0.5 flex-row items-center gap-2">
					{item.year ? (
						<Text className="text-muted-foreground text-xs">{item.year}</Text>
					) : null}
					{item.rating && item.rating > 0 ? (
						<View className="flex-row items-center gap-0.5">
							<Star color={colors.accent} fill={colors.accent} size={11} />
							<Text className="text-muted-foreground text-xs">
								{item.rating.toFixed(1)}/10
							</Text>
						</View>
					) : null}
				</View>
			)}
		</>
	);
}

/**
 * Action-enabled card. Mounts the watch data hooks, overlays a corner watched
 * toggle for movies and episodes, and opens a quick-actions sheet on long press. Split out from the base so opting out keeps the
 * read-only path free of any data hooks. Episode cards (item.episode set) scope
 * every action to the single episode while keeping the show-based id.
 */
function MediaCardWithActions({
	item,
	watchCount,
	deferPoster,
}: {
	item: MediaCardItem;
	watchCount?: number;
	deferPoster?: boolean;
}) {
	const colors = useThemeColors();
	const { isAuthenticated, user } = useAuth();
	const { showDialog } = useDialog();
	const confirmRemoveWatches = useConfirmRemoveWatches();
	const mediaId = String(item.id);
	const ep = item.episode;
	const isMovie = item.type === "movie" && !ep;
	const seasonNumber = isMovie || ep ? undefined : item.seasonNumber;
	const isSeason = seasonNumber !== undefined;
	const name = isSeason ? `${item.title} Season ${seasonNumber}` : item.title;
	// Whose sheets these are: a list reuses this card for other titles.
	const owner = [
		user?.did,
		item.type,
		mediaId,
		ep?.seasonNumber ?? seasonNumber,
		ep?.episodeNumber,
	].join(":");

	const watchStatus = useWatchStatus(
		isMovie
			? { mediaType: "movie", movieId: mediaId, skipHistory: true }
			: { mediaType: "show", showId: mediaId, skipHistory: !ep },
	);
	const watchActions = useWatchActions(
		isMovie
			? { mediaType: "movie", movieId: mediaId }
			: { mediaType: "show", showId: mediaId },
	);
	const progressQuery = useShowProgressForShow(mediaId, !isMovie && !ep);
	const retryProgress = useRetryShowProgress(mediaId);
	const wholeShowProgress = findShowProgress(progressQuery.data, mediaId);
	// The query can cover a whole List: another batch may load after this one.
	const isProgressLoading =
		!isMovie && !ep && progressQuery.isLoading && !wholeShowProgress;
	// What this card stands for: the show, or its one Season.
	const showProgress = isSeason
		? wholeShowProgress?.seasons.find(
				(season) => season.seasonNumber === seasonNumber,
			)
		: wholeShowProgress;
	const isPartialShow = !isMovie && !ep && showProgress?.state === "partial";
	const isCompleteShow = !isMovie && !ep && showProgress?.state === "complete";
	// A failed refresh leaves the loaded progress usable, and so its actions.
	const isProgressUnavailable =
		!isMovie &&
		!ep &&
		!isProgressLoading &&
		(!showProgress || showProgress.state === "unavailable");
	// The show's progress loaded, but has no entry for this Season: the specials
	// (Season 0). Reading it again would not help.
	const isUntrackedSeason =
		isSeason &&
		!showProgress &&
		!!wholeShowProgress &&
		wholeShowProgress.state !== "unavailable";
	const availableShowProgress =
		!isMovie &&
		!ep &&
		showProgress?.state !== "unavailable" &&
		(showProgress?.episodesTotal ?? 0) > 0
			? showProgress
			: undefined;
	// The sheets, and the rating, note and List hooks behind them, wait for the
	// first long press. A screen of posters otherwise builds four closed sheets
	// per card. Once mounted they stay, so a sheet can finish closing.
	const [engaged, setEngaged] = useOwnedState(owner, false);
	const [quickVisible, setQuickVisible] = useOwnedState(owner, false);

	// Movie / episode: watched. Show: currently tracking (no single "watched").
	const watched = isMovie
		? !!watchStatus.isWatched
		: ep
			? !!watchStatus.isEpisodeWatched?.(ep.seasonNumber, ep.episodeNumber)
			: isCompleteShow;
	// How many Watch records removal would delete. Unknown for a whole show:
	// progress counts distinct episodes, not rewatches, so the dialog always asks.
	const removalEntryCount = isMovie
		? watchStatus.totalMovieWatches
		: ep
			? watchStatus.episodeWatchCount(ep.seasonNumber, ep.episodeNumber)
			: undefined;
	// What the badge states. Only movies and episodes are Watched; a show is
	// tracked through its episodes, so "watched N times" is not a quantity it
	// has.
	const badgeWatchCount = watchCount ?? removalEntryCount;
	const isWatchPending = isMovie
		? watchActions.isMarkMoviePending || watchActions.isUnmarkMoviePending
		: ep
			? watchActions.isMarkEpisodePending || watchActions.isUnmarkEpisodePending
			: isSeason
				? watchActions.isMarkSeasonPending || watchActions.isUnmarkSeasonPending
				: watchActions.isMarkShowPending || watchActions.isUnmarkShowPending;

	const removeFromShelf = () => {
		if (isMovie) watchActions.unmarkMovieWatched();
		else if (ep)
			watchActions.unmarkEpisodeWatched(ep.seasonNumber, ep.episodeNumber);
		else if (isSeason) watchActions.unmarkSeasonWatched(seasonNumber);
		else watchActions.unmarkShowWatched();
	};

	const addToShelf = () => {
		if (isSeason) watchActions.markSeasonWatched(seasonNumber);
		else watchActions.markShowWatched();
	};

	const toggleWatched = () => {
		if (!isAuthenticated) return;
		if (isProgressUnavailable) {
			router.push(href(item));
			return;
		}
		// Removal deletes every Watch behind this card, so a card standing for
		// more than one asks first (same guard as the Web card).
		if (watched) {
			confirmRemoveWatches({
				title: ep
					? `${ep.episodeTitle ?? item.title} S${ep.seasonNumber}E${ep.episodeNumber}`
					: name,
				entryCount: removalEntryCount,
				onConfirm: removeFromShelf,
			});
			return;
		}
		if (isMovie) watchActions.markMovieWatched();
		else if (ep)
			watchActions.markEpisodeWatched(ep.seasonNumber, ep.episodeNumber);
		else if (isPartialShow && showProgress) {
			const remaining = showProgress.remainingEpisodes;
			showDialog({
				title: "Mark remaining episodes watched?",
				description: `This will add Watches for the ${remaining} remaining aired episodes of ${name}.`,
				actions: [
					{ label: "Cancel" },
					{
						label: "Mark remaining",
						onPress: addToShelf,
					},
				],
			});
		} else addToShelf();
	};

	// Movies/episodes toggle a single watched state; shows toggle "on shelf"
	// (tracking) via markShowWatched — all three handled by toggleWatched above.
	// A Season without progress gets no toggle: its state would be a guess, and
	// the card itself already links to the Season page.
	const hasToggle = isAuthenticated && !(isSeason && isProgressUnavailable);
	const cornerToggle = hasToggle ? (
		<Pressable
			hitSlop={8}
			onPress={(e) => {
				// Keep the tap on the overlay button, never the card's Link.
				e.stopPropagation();
				toggleWatched();
			}}
			disabled={isWatchPending || isProgressLoading}
			accessibilityHint={
				isProgressUnavailable
					? "Opens the show to manage your shelf"
					: undefined
			}
			accessibilityState={{
				busy: isWatchPending || isProgressLoading,
				checked: watched,
			}}
			accessibilityLabel={
				isPartialShow
					? `${showProgress?.episodesWatched} of ${showProgress?.episodesTotal} episodes watched. Mark remaining watched`
					: watched && badgeWatchCount
						? `${badgeWatchCount} ${badgeWatchCount === 1 ? "watch" : "watches"} logged. Remove from shelf`
						: watched
							? "Remove from shelf"
							: "Add to shelf"
			}
			// Pending drops back to the neutral dark circle: one in-progress look
			// whichever way the toggle is going, instead of a yellow "on shelf"
			// badge while the removal is still in flight.
			className={
				(isPartialShow || watched) && !isWatchPending
					? `absolute top-1.5 right-1.5 h-7 items-center justify-center rounded-full bg-primary ${badgeWatchCount && badgeWatchCount > 1 ? "flex-row px-2" : "w-7"}`
					: "absolute top-1.5 right-1.5 size-7 items-center justify-center rounded-full bg-black/70"
			}
		>
			{isProgressLoading ? (
				<View className="h-3.5 w-5 animate-pulse rounded-full bg-white/35" />
			) : isWatchPending ? (
				<ActivityIndicator size="small" color="#ffffff" />
			) : isPartialShow ? (
				<Plus color={colors.accentForeground} size={16} strokeWidth={2.5} />
			) : watched ? (
				<>
					<Check color={colors.accentForeground} size={16} strokeWidth={3} />
					{badgeWatchCount && badgeWatchCount > 1 ? (
						<Text
							className="font-bold text-accent-foreground text-xs"
							style={{ fontVariant: ["tabular-nums"] }}
						>
							{badgeWatchCount}
						</Text>
					) : null}
				</>
			) : (
				<Plus color="#ffffff" size={16} strokeWidth={2.5} />
			)}
		</Pressable>
	) : null;

	return (
		<>
			<MediaCardBase
				item={item}
				overlay={cornerToggle}
				deferPoster={deferPoster}
				progress={availableShowProgress}
				isProgressLoading={isProgressLoading}
				onLongPress={
					isAuthenticated
						? () => {
								void Haptics.impactAsync(
									Haptics.ImpactFeedbackStyle.Medium,
								).catch(() => {});
								setEngaged(true);
								setQuickVisible(true);
							}
						: undefined
				}
			/>

			{engaged ? (
				// Keyed, so a sheet still sliding away can't write to the next owner.
				<MediaCardSheets
					key={owner}
					item={item}
					name={name}
					quickVisible={quickVisible}
					onQuickDismiss={() => setQuickVisible(false)}
					watched={watched}
					isWatchPending={isWatchPending}
					shelfDisabled={isProgressLoading}
					onRetryShelf={isProgressUnavailable ? retryProgress : undefined}
					onToggleWatched={isUntrackedSeason ? undefined : toggleWatched}
				/>
			) : null}
		</>
	);
}

/**
 * The quick-actions sheet and the rating, List and note sheets it opens, with
 * the data they read. Mounting this is what starts those reads: fetching them
 * per card on mount was enough to spend the API's whole per-minute budget, and
 * the sheet then opened on a 429 and showed no lists at all.
 */
function MediaCardSheets({
	item,
	name,
	quickVisible,
	onQuickDismiss,
	watched,
	isWatchPending,
	shelfDisabled,
	onRetryShelf,
	onToggleWatched,
}: {
	item: MediaCardItem;
	/** The Season is named here, not in the item's title. */
	name: string;
	quickVisible: boolean;
	onQuickDismiss: () => void;
	watched: boolean;
	isWatchPending: boolean;
	shelfDisabled: boolean;
	onRetryShelf?: () => void;
	onToggleWatched?: () => void;
}) {
	const mediaId = String(item.id);
	const ep = item.episode;
	// Episodes carry their coordinates so rating/note/list resolve to the episode
	// (mediaType stays "show" + mediaId = showId; the coords narrow it).
	const target = {
		mediaType: item.type,
		mediaId,
		seasonNumber: ep?.seasonNumber ?? item.seasonNumber,
		episodeNumber: ep?.episodeNumber,
	};
	const [ratingVisible, setRatingVisible] = useState(false);
	const [listVisible, setListVisible] = useState(false);
	const [noteVisible, setNoteVisible] = useState(false);
	const review = useReview(target);
	const note = useNote(target);
	const listMembership = useListMembership({
		...target,
		observePendingAdds: listVisible,
	});

	return (
		<>
			<MediaQuickActionsSheet
				checkInTarget={
					item.type === "movie" || ep
						? {
								mediaId,
								seasonNumber: ep?.seasonNumber,
								episodeNumber: ep?.episodeNumber,
							}
						: undefined
				}
				visible={quickVisible}
				onDismiss={onQuickDismiss}
				title={name}
				watched={watched}
				isWatchPending={isWatchPending}
				hasNote={!!note.note?.content}
				noteDisabled={!note.isKnown}
				onRetryNote={
					!note.isKnown && note.isError ? () => void note.refetch() : undefined
				}
				rateDisabled={!review.isRatingKnown}
				onRetryRate={
					!review.isRatingKnown && review.isRatingError
						? () => void review.refetchRating()
						: undefined
				}
				shelfDisabled={shelfDisabled}
				onRetryShelf={onRetryShelf}
				onToggleWatched={
					onToggleWatched
						? () => {
								onToggleWatched();
								onQuickDismiss();
							}
						: undefined
				}
				onRate={() => {
					onQuickDismiss();
					setRatingVisible(true);
				}}
				onAddToList={() => {
					onQuickDismiss();
					setListVisible(true);
				}}
				onEditNote={() => {
					onQuickDismiss();
					setNoteVisible(true);
				}}
			/>

			<RatingSheet
				visible={ratingVisible}
				onDismiss={() => setRatingVisible(false)}
				rating={review.rating}
				onChange={review.setRating}
				onClear={review.clearRating}
				isClearing={review.isClearingRating}
			/>

			<AddToListSheet
				visible={listVisible}
				onDismiss={() => setListVisible(false)}
				memberships={listMembership.memberships}
				isLoading={listMembership.isLoading}
				isLoadError={listMembership.isLoadError}
				onRetry={listMembership.refetch}
				onToggle={listMembership.toggle}
				pendingRetry={listMembership.pendingRetry}
				cancelPendingAdd={listMembership.cancelPendingAdd}
			/>

			<NoteEditorSheet
				visible={noteVisible}
				onDismiss={() => setNoteVisible(false)}
				initialContent={note.note?.content ?? ""}
				isEditing={!!note.note?.content}
				onSave={note.saveNote}
				onDelete={
					note.note?.content
						? () => {
								void note.deleteNote();
								setNoteVisible(false);
							}
						: undefined
				}
				isSaving={note.isSaving}
				isDeleting={note.isDeleting}
			/>
		</>
	);
}
