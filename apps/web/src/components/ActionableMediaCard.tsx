import { useState } from "react";
import ConfirmDialog from "#/components/ConfirmDialog";
import ConfirmRemoveDialog from "#/components/ConfirmRemoveDialog";
import ManageListsDialog from "#/components/ManageListsDialog";
import MediaCard from "#/components/MediaCard";
import { useAuth } from "#/lib/auth-context";
import { formatDateTime } from "#/lib/date-utils";
import {
	useListItemStatus,
	useMediaWatchStatus,
	useShowProgressForShow,
} from "#/lib/hooks";
import { useWatchActions } from "#/lib/hooks/useWatchActions";

/**
 * True from the first time a dialog opens. A page of cards then mounts no
 * closed dialogs, and one that was opened stays for its exit animation.
 */
function useOpenedOnce(open: boolean) {
	const [opened, setOpened] = useState(open);
	if (open && !opened) setOpened(true);
	return opened || open;
}

interface ActionableMediaCardProps {
	id: string | number;
	title: string;
	displayTitle?: string;
	posterUrl: string;
	imageLoading?: "eager" | "lazy";
	backdropUrl?: string;
	type: "movie" | "show";
	/** What the card stands for, when `type` is only the title it belongs to. */
	mediaType?: "movie" | "show" | "season" | "episode";
	tmdbRating?: number;
	globalRating?: number;
	userRating?: number;
	duration?: string;
	episodeInfo?: string;
	watchedDate?: string;
	undatedWatch?: boolean;
	seasonNumber?: number;
	episodeNumber?: number;
	role?: string;
	year?: string | number;
	size?: "sm" | "md" | "lg";
	fill?: boolean;
	layout?: "poster" | "backdrop";
	interactive?: boolean;
	isWatched?: boolean;
	watchCount?: number;
	onRemove?: () => void;
	isRemoving?: boolean;
}

export default function ActionableMediaCard({
	id,
	title,
	displayTitle,
	posterUrl,
	imageLoading,
	backdropUrl,
	type,
	mediaType,
	tmdbRating,
	globalRating,
	userRating,
	duration,
	episodeInfo,
	watchedDate,
	undatedWatch = false,
	seasonNumber,
	episodeNumber,
	role,
	year,
	size = "md",
	fill = false,
	layout = "poster",
	interactive: interactiveProp = true,
	isWatched: isWatchedProp,
	watchCount,
	onRemove,
	isRemoving = false,
}: ActionableMediaCardProps) {
	const [listDialogOpen, setListDialogOpen] = useState(false);
	const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
	const [confirmRemainingOpen, setConfirmRemainingOpen] = useState(false);
	const mountListDialog = useOpenedOnce(listDialogOpen);
	const mountConfirmRemove = useOpenedOnce(confirmRemoveOpen);
	const mountConfirmRemaining = useOpenedOnce(confirmRemainingOpen);

	const { userSettings } = useAuth();
	const userTimezone = userSettings?.timezone;
	const userTimeFormat = userSettings?.timeFormat;

	const formattedWatchedDate = watchedDate
		? formatDateTime(watchedDate, userTimezone, userTimeFormat)
		: undatedWatch
			? "No date"
			: undefined;

	const isMovie = type === "movie";
	const mediaId = String(id);
	const isEpisode =
		!isMovie &&
		typeof seasonNumber === "number" &&
		typeof episodeNumber === "number";
	// One Season of the show in `id`: its progress and actions stay in there.
	const isSeason = !isMovie && !isEpisode && typeof seasonNumber === "number";
	const isShow = !isMovie && !isEpisode && !isSeason;
	// An episode or Season whose numbers the API left out. `id` is its show's, so
	// the card offers no actions and no progress: both would be the show's.
	const isIncomplete =
		mediaType === "episode"
			? !isEpisode
			: mediaType === "season" && seasonNumber === undefined;
	const interactive = interactiveProp && !isIncomplete;
	const name = isSeason ? `${title} Season ${seasonNumber}` : title;

	const { listsForItem, otherLists } = useListItemStatus({
		mediaType: type,
		mediaId: String(id),
		seasonNumber,
		episodeNumber,
	});

	// Undefined until the read answers, so the card does not claim either way.
	const isInAnyList = listsForItem && otherLists.length > 0;

	const watchActions = useWatchActions(
		isMovie
			? { mediaType: "movie", movieId: mediaId }
			: { mediaType: "show", showId: mediaId },
	);

	const watchStatusOptions = isMovie
		? ({ mediaType: "movie", movieId: mediaId, skipHistory: true } as const)
		: ({
				mediaType: "show",
				showId: mediaId,
				skipHistory: !isEpisode,
			} as const);

	const {
		isWatched: queryIsWatched,
		movieWatchCount,
		episodeWatchCount,
	} = useMediaWatchStatus(watchStatusOptions);
	const progressQuery = useShowProgressForShow(
		mediaId,
		!isMovie && !isEpisode && !isIncomplete,
	);
	const wholeShowProgress = progressQuery.data?.items.find(
		(item) => item.showId === mediaId,
	);
	// What this card stands for: the show, or its one Season.
	const showProgress = isSeason
		? wholeShowProgress?.seasons.find(
				(season) => season.seasonNumber === seasonNumber,
			)
		: wholeShowProgress;
	// Progress has no entry for the specials (Season 0). Without one the state
	// would be a guess, so the card only links to the Season page.
	const canToggleWatched =
		interactive && !(isSeason && !progressQuery.isLoading && !showProgress);
	const isPartialShow =
		!isMovie && !isEpisode && showProgress?.state === "partial";
	const isCompleteShow =
		!isMovie && !isEpisode && showProgress?.state === "complete";
	const isProgressUnavailable =
		isShow && (progressQuery.isError || showProgress?.state === "unavailable");

	const episodeCount = isEpisode
		? episodeWatchCount(seasonNumber, episodeNumber)
		: 0;
	const watched =
		isWatchedProp !== undefined
			? isWatchedProp
			: isMovie
				? (queryIsWatched ?? false)
				: isEpisode
					? episodeCount > 0
					: isCompleteShow;

	// How many Watch records unmarking would delete. Unknown for a whole show:
	// progress counts distinct episodes, not rewatches, so the dialog always asks.
	const confirmEntryCount = isMovie
		? movieWatchCount || 0
		: isEpisode
			? episodeCount
			: undefined;
	// What the badge states. Only movies and episodes are Watched; a show is
	// tracked through its episodes, so "watched N times" is not a quantity it
	// has.
	const resolvedWatchCount = watchCount ?? confirmEntryCount;

	const handleMarkWatched = () => {
		if (isMovie) {
			watchActions.markMovieWatched();
		} else if (
			isEpisode &&
			seasonNumber !== undefined &&
			episodeNumber !== undefined
		) {
			watchActions.markEpisodeWatched(seasonNumber, episodeNumber);
		} else if (isPartialShow) {
			setConfirmRemainingOpen(true);
		} else {
			markAllEpisodes();
		}
	};

	const markAllEpisodes = () => {
		if (isSeason) watchActions.markSeasonWatched(seasonNumber);
		else watchActions.markShowWatched();
	};

	const handleConfirmRemaining = () => {
		markAllEpisodes();
		setConfirmRemainingOpen(false);
	};

	const handleUnmarkWatched = () => {
		if (confirmEntryCount === undefined || confirmEntryCount > 1) {
			setConfirmRemoveOpen(true);
			return;
		}

		if (isMovie) {
			watchActions.unmarkMovieWatched();
		} else if (
			isEpisode &&
			seasonNumber !== undefined &&
			episodeNumber !== undefined
		) {
			watchActions.unmarkEpisodeWatched(seasonNumber, episodeNumber);
		}
	};

	const handleConfirmRemove = () => {
		if (isMovie) {
			watchActions.unmarkMovieWatched();
		} else if (
			isEpisode &&
			seasonNumber !== undefined &&
			episodeNumber !== undefined
		) {
			watchActions.unmarkEpisodeWatched(seasonNumber, episodeNumber, "all");
		} else if (isSeason) {
			watchActions.unmarkSeasonWatched(seasonNumber);
		} else {
			watchActions.unmarkShowWatched();
		}
		setConfirmRemoveOpen(false);
	};

	return (
		<>
			<MediaCard
				imageLoading={imageLoading}
				id={id}
				title={title}
				displayTitle={displayTitle}
				posterUrl={posterUrl}
				backdropUrl={backdropUrl}
				type={type}
				tmdbRating={tmdbRating}
				globalRating={globalRating}
				userRating={userRating}
				duration={duration}
				episodeInfo={episodeInfo}
				watchedDate={formattedWatchedDate}
				seasonNumber={seasonNumber}
				episodeNumber={episodeNumber}
				role={role}
				year={year}
				size={size}
				fill={fill}
				layout={layout}
				isWatched={watched}
				watchCount={resolvedWatchCount}
				episodeProgress={
					!isMovie &&
					!isEpisode &&
					showProgress &&
					showProgress.state !== "unavailable" &&
					showProgress.episodesTotal > 0
						? {
								watched: showProgress.episodesWatched,
								total: showProgress.episodesTotal,
								percentage: showProgress.percentage,
							}
						: undefined
				}
				isProgressLoading={!isMovie && !isEpisode && progressQuery.isLoading}
				isProgressUnavailable={isProgressUnavailable}
				onMarkWatched={canToggleWatched ? handleMarkWatched : undefined}
				onUnmarkWatched={canToggleWatched ? handleUnmarkWatched : undefined}
				onManageLists={
					interactive && !onRemove ? () => setListDialogOpen(true) : undefined
				}
				onRemove={onRemove}
				isRemoving={isRemoving}
				isMarkWatchedPending={
					isMovie
						? watchActions.isMarkMoviePending
						: isEpisode
							? watchActions.isMarkEpisodePending
							: isSeason
								? watchActions.isMarkSeasonPending
								: watchActions.isMarkShowPending
				}
				isUnmarkWatchedPending={
					isMovie
						? watchActions.isUnmarkMoviePending
						: isEpisode
							? watchActions.isUnmarkEpisodePending
							: watchActions.isUnmarkShowPending
				}
				isInAnyList={isInAnyList}
			/>
			{interactive && mountListDialog && (
				<ManageListsDialog
					mediaType={type}
					mediaId={mediaId}
					seasonNumber={seasonNumber}
					episodeNumber={episodeNumber}
					open={listDialogOpen}
					onOpenChange={setListDialogOpen}
					title={
						isInAnyList === false
							? `Add "${name}" to lists`
							: `Manage lists for "${name}"`
					}
				/>
			)}
			{interactive && mountConfirmRemaining && (
				<ConfirmDialog
					open={confirmRemainingOpen}
					onOpenChange={setConfirmRemainingOpen}
					title="Mark remaining episodes watched?"
					description={`This will add Watches for the ${showProgress?.remainingEpisodes ?? 0} remaining aired episodes of ${displayTitle || name}.`}
					confirmLabel="Mark remaining"
					onConfirm={handleConfirmRemaining}
					isPending={
						isSeason
							? watchActions.isMarkSeasonPending
							: watchActions.isMarkShowPending
					}
					variant="default"
				/>
			)}
			{interactive && mountConfirmRemove && (
				<ConfirmRemoveDialog
					open={confirmRemoveOpen}
					onOpenChange={setConfirmRemoveOpen}
					title={displayTitle || name}
					entryCount={confirmEntryCount}
					onConfirm={handleConfirmRemove}
					isPending={
						isMovie
							? watchActions.isUnmarkMoviePending
							: isEpisode
								? watchActions.isUnmarkEpisodePending
								: watchActions.isUnmarkShowPending
					}
				/>
			)}
		</>
	);
}
