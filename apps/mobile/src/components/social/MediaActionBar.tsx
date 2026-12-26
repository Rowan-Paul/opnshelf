import { Check, MoreHorizontal, Plus } from "lucide-react-native";
import { ActivityIndicator, Pressable, View } from "react-native";
import { NoteEditorSheet } from "@/components/detail/NoteEditorSheet";
import { RatingSheet } from "@/components/detail/RatingSheet";
import { AddToListSheet } from "@/components/lists/AddToListSheet";
import { MediaQuickActionsSheet } from "@/components/media/MediaQuickActionsSheet";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { useConfirmRemoveWatches } from "@/lib/use-confirm-remove-watches";
import { useListMembership } from "@/lib/use-lists";
import { useNote } from "@/lib/use-note";
import { useOwnedState } from "@/lib/use-owned-state";
import { useReview } from "@/lib/use-review";
import { useWatchActions } from "@/lib/use-watch-actions";
import { useWatchStatus } from "@/lib/use-watch-status";
import { useThemeColors } from "@/theme/colors";

/**
 * Inline action layer for a feed card: a one-tap "Add to shelf" toggle plus a
 * ⋯ button that opens the shared quick-actions sheet (rate / add-to-list /
 * note). Self-contained — it mounts the same watch/rating/note/list hooks and
 * sheets that `MediaCard`'s action layer uses, so the activity feed gets the
 * full action set without duplicating the wiring. Renders nothing for signed-out
 * users. Episode coordinates scope every action to the single episode while the
 * id stays show-based (so the show-keyed hooks resolve).
 */
export function MediaActionBar({
	type,
	id,
	title,
	episode: ep,
}: {
	type: "movie" | "show";
	id: string;
	title: string;
	episode?: { seasonNumber: number; episodeNumber: number };
}) {
	const colors = useThemeColors();
	const { isAuthenticated, user } = useAuth();
	const confirmRemoveWatches = useConfirmRemoveWatches();
	const isMovie = type === "movie" && !ep;
	// Whose sheets these are: a list reuses this bar for other titles.
	const owner = [user?.did, type, id, ep?.seasonNumber, ep?.episodeNumber].join(
		":",
	);

	const watchStatus = useWatchStatus(
		isMovie
			? { mediaType: "movie", movieId: id, skipHistory: true }
			: { mediaType: "show", showId: id },
	);
	const watchActions = useWatchActions(
		isMovie
			? { mediaType: "movie", movieId: id }
			: { mediaType: "show", showId: id },
	);
	const coords = ep
		? { seasonNumber: ep.seasonNumber, episodeNumber: ep.episodeNumber }
		: {};
	// Rating, note and Lists only show inside the menu, so their reads wait for
	// a finger on the ⋯ button: a feed page of bars otherwise asks for all of
	// them on every launch. The shelf button's state is on the bar and stays.
	const [engaged, setEngaged] = useOwnedState(owner, false);
	const review = useReview({
		mediaType: type,
		mediaId: id,
		...coords,
		enabled: engaged,
	});
	const note = useNote({
		mediaType: type,
		mediaId: id,
		...coords,
		enabled: engaged,
	});
	const [listVisible, setListVisible] = useOwnedState(owner, false);
	const listMembership = useListMembership({
		observePendingAdds: listVisible,
		mediaType: type,
		mediaId: id,
		...coords,
		enabled: engaged,
	});

	const [quickVisible, setQuickVisible] = useOwnedState(owner, false);
	const [ratingVisible, setRatingVisible] = useOwnedState(owner, false);
	const [noteVisible, setNoteVisible] = useOwnedState(owner, false);

	const watched = isMovie
		? !!watchStatus.isWatched
		: ep
			? !!watchStatus.isEpisodeWatched?.(ep.seasonNumber, ep.episodeNumber)
			: !!watchStatus.isTracking;
	const isWatchPending = isMovie
		? watchActions.isMarkMoviePending || watchActions.isUnmarkMoviePending
		: ep
			? watchActions.isMarkEpisodePending || watchActions.isUnmarkEpisodePending
			: watchActions.isMarkShowPending || watchActions.isUnmarkShowPending;

	// Watches this feed item's toggle would delete, so a rewatch can warn before
	// wiping them all (the removal itself is always mode "all").
	const watchEntryCount = isMovie
		? watchStatus.totalMovieWatches
		: ep
			? watchStatus.episodeWatchCount(ep.seasonNumber, ep.episodeNumber)
			: (watchStatus.showWatchHistory?.length ?? 0);

	const removeFromShelf = () => {
		if (isMovie) watchActions.unmarkMovieWatched();
		else if (ep)
			watchActions.unmarkEpisodeWatched(ep.seasonNumber, ep.episodeNumber);
		else watchActions.unmarkShowWatched();
	};

	const toggleWatched = () => {
		if (!isAuthenticated) return;
		if (watched) {
			confirmRemoveWatches({
				title: ep ? `${title} S${ep.seasonNumber}E${ep.episodeNumber}` : title,
				entryCount: watchEntryCount,
				onConfirm: removeFromShelf,
			});
			return;
		}
		if (isMovie) watchActions.markMovieWatched();
		else if (ep)
			watchActions.markEpisodeWatched(ep.seasonNumber, ep.episodeNumber);
		else watchActions.markShowWatched();
	};

	if (!isAuthenticated) return null;

	return (
		<>
			<View className="mt-1 flex-row items-center gap-2">
				<Pressable
					onPress={(e) => {
						e.stopPropagation();
						toggleWatched();
					}}
					disabled={isWatchPending}
					className={`flex-row items-center gap-1.5 rounded-lg border px-3 py-1.5 ${
						watched
							? "border-border bg-background-subtle"
							: "border-primary bg-primary"
					}`}
					style={{ opacity: isWatchPending ? 0.6 : 1 }}
				>
					{isWatchPending ? (
						<ActivityIndicator size="small" color={colors.mutedForeground} />
					) : watched ? (
						<Check color={colors.mutedForeground} size={15} strokeWidth={3} />
					) : (
						<Plus color={colors.accentForeground} size={15} strokeWidth={2.5} />
					)}
					<Text
						className={`font-semibold text-xs ${
							watched ? "text-muted-foreground" : "text-primary-foreground"
						}`}
					>
						{watched ? "On shelf" : "Add to shelf"}
					</Text>
				</Pressable>

				<Pressable
					hitSlop={8}
					onPressIn={() => setEngaged(true)}
					onPress={(e) => {
						e.stopPropagation();
						// Screen readers activate the button without a press-in.
						setEngaged(true);
						setQuickVisible(true);
					}}
					className="size-8 items-center justify-center rounded-lg border border-border"
				>
					<MoreHorizontal color={colors.mutedForeground} size={18} />
				</Pressable>
			</View>

			{/* Keyed, so a sheet still sliding away can't write to the next owner. */}
			<MediaQuickActionsSheet
				key={`quick:${owner}`}
				checkInTarget={
					isMovie || ep
						? {
								mediaId: id,
								seasonNumber: ep?.seasonNumber,
								episodeNumber: ep?.episodeNumber,
							}
						: undefined
				}
				visible={quickVisible}
				onDismiss={() => setQuickVisible(false)}
				title={title}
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
				onToggleWatched={() => {
					toggleWatched();
					setQuickVisible(false);
				}}
				onRate={() => {
					setQuickVisible(false);
					setRatingVisible(true);
				}}
				onAddToList={() => {
					setQuickVisible(false);
					setListVisible(true);
				}}
				onEditNote={() => {
					setQuickVisible(false);
					setNoteVisible(true);
				}}
			/>

			<RatingSheet
				key={`rating:${owner}`}
				visible={ratingVisible}
				onDismiss={() => setRatingVisible(false)}
				rating={review.rating}
				onChange={review.setRating}
				onClear={review.clearRating}
				isClearing={review.isClearingRating}
			/>

			<AddToListSheet
				key={`lists:${owner}`}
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
				key={`note:${owner}`}
				visible={noteVisible}
				onDismiss={() => setNoteVisible(false)}
				initialContent={note.note?.content ?? ""}
				isEditing={!!note.note?.content}
				onSave={(content) => {
					void note.saveNote(content);
					setNoteVisible(false);
				}}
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
