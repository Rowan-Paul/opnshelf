import {
	Bookmark,
	Check,
	Disc,
	Ellipsis,
	Heart,
	ListPlus,
	Loader2,
	MessageSquarePlus,
	RotateCw,
	Share2,
	Star,
	StickyNote,
} from "lucide-react";
import { useRef, useState } from "react";
import { posthog } from "#/integrations/posthog/provider";
import { useAuth } from "#/lib/auth-context";
import {
	useLibraryForItem,
	useListActions,
	useListItemStatus,
} from "#/lib/hooks";
import { useNote } from "#/lib/hooks/useNotes";
import { useRating } from "#/lib/hooks/useRatings";
import { useMediaReviews } from "#/lib/hooks/useReviews";
import AddToLibraryDialog from "./AddToLibraryDialog";
import ManageListsDialog from "./ManageListsDialog";
import { NoteDialog } from "./NoteDialog";
import { type EditableReview, ReviewDialog } from "./ReviewDialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu";

interface MediaActionsBarProps {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

export default function MediaActionsBar({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: MediaActionsBarProps) {
	const { user } = useAuth();
	const userDid = user?.did ?? "";

	const [shareSuccess, setShareSuccess] = useState(false);
	const [noteDialogOpen, setNoteDialogOpen] = useState(false);
	const [rateReviewDialogOpen, setRateReviewDialogOpen] = useState(false);
	const [editingReview, setEditingReview] = useState<EditableReview>();
	const [libraryDialogOpen, setLibraryDialogOpen] = useState(false);
	const [listsDialogOpen, setListsDialogOpen] = useState(false);
	const moreActionsRef = useRef<HTMLButtonElement>(null);
	const listsReturnFocusRef = useRef<HTMLButtonElement>(null);

	const openListsDialog = (trigger: HTMLButtonElement | null) => {
		listsReturnFocusRef.current = trigger;
		setListsDialogOpen(true);
	};

	const { data: ownedFormats } = useLibraryForItem({
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const ownedCount = ownedFormats?.length ?? 0;

	const {
		listsForItem,
		isInWatchlist,
		isInFavorites,
		customListsWithStatus,
		isLoadError: isListsError,
		refetch: refetchLists,
	} = useListItemStatus({
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	// Until the read answers, a click could only guess between add and remove.
	const isListsLoading = !listsForItem && !isListsError;
	const customListCount = (customListsWithStatus ?? []).filter(
		(list) => list.isInList,
	).length;
	const { toggleWatchlist, toggleFavorites, activeListAction, isPending } =
		useListActions({ mediaType, mediaId, seasonNumber, episodeNumber });

	const { data: note } = useNote({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const { data: ratingRecord } = useRating({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const rating = ratingRecord?.rating ?? 0;
	const {
		data: reviews,
		isPending: reviewsPending,
		isError: reviewsError,
		refetch: refetchReviews,
	} = useMediaReviews({
		authorDid: userDid,
		enabled: !!userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const hasReviewed = !!reviews?.items.length;
	const openReview = () => {
		if (reviewsError) {
			void refetchReviews();
			return;
		}
		const latest = reviews?.items[0];
		setEditingReview(
			latest
				? {
						id: latest.id,
						title: latest.reviewTitle,
						markdown: latest.markdown,
						spoiler: latest.spoiler,
						mirrorToBlog: latest.mirrorToBlog,
					}
				: undefined,
		);
		setRateReviewDialogOpen(true);
	};

	const handleShare = async () => {
		const url = window.location.href;
		if (navigator.share) {
			try {
				await navigator.share({ title: document.title, url });
				posthog.capture("share_completed", { surface: "media_detail" });
			} catch {
				// User cancelled or share failed
			}
		} else if (navigator.clipboard) {
			try {
				await navigator.clipboard.writeText(url);
				posthog.capture("share_completed", { surface: "media_detail" });
				setShareSuccess(true);
				setTimeout(() => setShareSuccess(false), 2000);
			} catch {
				// Clipboard write failed
			}
		}
	};

	return (
		<>
			{/*
				Compact desktop hierarchy: immediate tracking actions stay in the hero;
				less frequent editorial and organisation actions live under More.
			*/}
			<div className="contents lg:flex lg:shrink-0 lg:flex-nowrap lg:items-center lg:gap-2">
				<button
					type="button"
					onClick={() =>
						isListsError ? refetchLists() : toggleWatchlist(isInWatchlist)
					}
					disabled={isPending || isListsLoading}
					aria-label={
						isListsError
							? "Couldn’t load your Watchlist. Try again"
							: isListsLoading
								? "Watchlist, loading"
								: undefined
					}
					className="btn btn-secondary h-10 w-10 justify-center p-0 lg:w-auto lg:gap-2 lg:px-3"
				>
					{activeListAction === "watchlist" ? (
						<>
							<Loader2 className="size-5 animate-spin lg:size-4" />
							<span className="hidden lg:inline">Loading</span>
						</>
					) : isListsError ? (
						<>
							<RotateCw className="size-5 lg:size-4" />
							<span className="hidden lg:inline">Retry</span>
						</>
					) : isInWatchlist ? (
						<>
							<Bookmark className="size-5 fill-current lg:size-4" />
							<span className="hidden lg:inline">In Watchlist</span>
						</>
					) : (
						<>
							<Bookmark className="size-5 lg:size-4" />
							<span className="hidden lg:inline">Watchlist</span>
						</>
					)}
				</button>
				<button
					type="button"
					onClick={() =>
						isListsError ? refetchLists() : toggleFavorites(isInFavorites)
					}
					disabled={isPending || isListsLoading}
					className={`inline-flex h-10 w-10 items-center justify-center rounded-md border transition-all duration-150 disabled:opacity-60 ${isInFavorites ? "border-destructive/20 bg-destructive/10 text-destructive hover:bg-destructive/20" : "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"}`}
					aria-label={
						isListsError
							? "Couldn’t load Favorites. Try again"
							: isListsLoading
								? "Favorites, loading"
								: isInFavorites
									? "Remove from Favorites"
									: "Add to Favorites"
					}
				>
					{activeListAction === "favorites" ? (
						<Loader2 className="size-5 animate-spin" />
					) : isListsError ? (
						<RotateCw className="size-5" />
					) : (
						<Heart
							className={`size-5 ${isInFavorites ? "fill-current" : ""}`}
						/>
					)}
				</button>
				<button
					type="button"
					onClick={openReview}
					disabled={reviewsPending}
					title={
						reviewsError
							? "Could not load your reviews. Click to retry."
							: undefined
					}
					className={`inline-flex h-10 items-center justify-center gap-1 rounded-md border transition-all duration-150 lg:gap-2 ${rating > 0 ? "px-1.5 lg:px-3" : "w-10"} ${hasReviewed || rating > 0 ? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20" : "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"}`}
					aria-label={
						rating > 0
							? `Your rating: ${rating} out of 10. Rate and review`
							: "Rate and review"
					}
				>
					{rating > 0 ? (
						<>
							<Star className="size-4 fill-current lg:size-5" />
							<span className="font-medium text-xs tabular-nums lg:text-sm">
								{rating}/10
							</span>
						</>
					) : (
						<MessageSquarePlus className="size-5" />
					)}
				</button>
				{/* Below lg, Share lives in the More menu so the action row fits one line */}
				<button
					type="button"
					onClick={handleShare}
					className="hidden h-10 w-10 items-center justify-center rounded-md border border-(--border) bg-(--background-elevated) text-(--foreground) transition-all duration-150 hover:border-(--border-strong) hover:bg-(--background-subtle) lg:inline-flex"
					aria-label={shareSuccess ? "Copied to clipboard" : "Share"}
				>
					{shareSuccess ? (
						<Check className="size-5 text-success" />
					) : (
						<Share2 className="size-5" />
					)}
				</button>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							className="btn btn-secondary h-10 w-10 justify-center p-0 lg:w-auto lg:px-3"
							ref={moreActionsRef}
							aria-label="More media actions"
						>
							<Ellipsis className="size-5 lg:size-4" />
							<span className="hidden lg:inline">More</span>
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-52">
						<DropdownMenuItem onSelect={() => setNoteDialogOpen(true)}>
							<StickyNote />
							{note === undefined
								? "Note"
								: note?.content
									? "Edit note"
									: "Add note"}
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => setLibraryDialogOpen(true)}>
							<Disc />
							{!ownedFormats
								? "Library"
								: ownedCount > 0
									? `Owned · ${ownedCount}`
									: "Add to library"}
						</DropdownMenuItem>
						<DropdownMenuItem
							onSelect={() => openListsDialog(moreActionsRef.current)}
						>
							<ListPlus />
							{!listsForItem
								? "Lists"
								: customListCount > 0
									? `Lists · ${customListCount}`
									: "Add to a list"}
						</DropdownMenuItem>
						<DropdownMenuItem className="lg:hidden" onSelect={handleShare}>
							<Share2 />
							Share
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>

			{/* Small screens retain direct, touch-friendly access to every action. */}
			<div className="hidden">
				<button
					type="button"
					onClick={() => toggleWatchlist(isInWatchlist)}
					disabled={isPending}
					className="btn btn-secondary gap-2"
				>
					{activeListAction === "watchlist" ? (
						<>
							<Loader2 className="size-4 animate-spin" />
							Loading
						</>
					) : isInWatchlist ? (
						<>
							<Bookmark className="size-4 fill-current" />
							In Watchlist
						</>
					) : (
						<>
							<Bookmark className="size-4" />
							Add to Watchlist
						</>
					)}
				</button>

				{/* Icon-only buttons wrap cleanly on small screens. */}
				<div className="flex w-full flex-wrap gap-3 sm:w-auto">
					{/* Favorites Button */}
					<button
						type="button"
						onClick={() => toggleFavorites(isInFavorites)}
						disabled={isPending}
						className={`inline-flex h-10 w-10 items-center justify-center rounded-md border transition-all duration-150 ${
							isInFavorites
								? "border-destructive/20 bg-destructive/10 text-destructive hover:bg-destructive/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={
							isInFavorites ? "Remove from Favorites" : "Add to Favorites"
						}
					>
						{activeListAction === "favorites" ? (
							<Loader2 className="size-5 animate-spin" />
						) : (
							<Heart
								className={`size-5 ${isInFavorites ? "fill-current" : ""}`}
							/>
						)}
					</button>

					{/* Note Button */}
					<button
						type="button"
						onClick={() => setNoteDialogOpen(true)}
						className={`inline-flex h-10 w-10 items-center justify-center rounded-md border transition-all duration-150 ${
							note?.content
								? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={note?.content ? "Edit note" : "Add note"}
					>
						<StickyNote
							className={`size-5 ${note?.content ? "fill-current" : ""}`}
						/>
					</button>

					{/* Rate Button */}
					<button
						type="button"
						onClick={openReview}
						disabled={reviewsPending}
						title={
							reviewsError
								? "Could not load your reviews. Click to retry."
								: undefined
						}
						className={`inline-flex h-10 items-center justify-center gap-2 rounded-md border px-3 transition-all duration-150 ${
							rating > 0
								? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={
							rating > 0 ? `Edit your rating: ${rating} out of 10` : "Rate this"
						}
					>
						<Star className={`size-5 ${rating > 0 ? "fill-current" : ""}`} />
						{rating > 0 ? <span className="text-sm">{rating}/10</span> : null}
					</button>

					{/* Library ("I own this") Button */}
					<button
						type="button"
						onClick={() => setLibraryDialogOpen(true)}
						className={`inline-flex h-10 items-center justify-center gap-2 rounded-md border px-3 transition-all duration-150 ${
							ownedCount > 0
								? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={
							ownedCount > 0 ? "Edit owned formats" : "Add to library"
						}
					>
						<Disc className="size-5" />
						{ownedCount > 0 ? (
							<span className="text-sm">Owned · {ownedCount}</span>
						) : null}
					</button>

					{/* Review Button */}
					<button
						type="button"
						onClick={openReview}
						disabled={reviewsPending}
						title={
							reviewsError
								? "Could not load your reviews. Click to retry."
								: undefined
						}
						className={`inline-flex h-10 w-10 items-center justify-center rounded-md border transition-all duration-150 ${
							hasReviewed
								? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={hasReviewed ? "Edit review" : "Write a review"}
					>
						<MessageSquarePlus className="size-5" />
					</button>

					{/* Lists Button */}
					<button
						type="button"
						onClick={(event) => openListsDialog(event.currentTarget)}
						className={`inline-flex h-10 items-center justify-center gap-2 rounded-md border px-3 transition-all duration-150 ${
							customListCount > 0
								? "border-(--accent)/20 bg-(--accent)/10 text-(--accent-text) hover:bg-(--accent)/20"
								: "border-(--border) bg-(--background-elevated) text-(--foreground) hover:border-(--border-strong) hover:bg-(--background-subtle)"
						}`}
						aria-label={customListCount > 0 ? "Edit lists" : "Add to a list"}
					>
						<ListPlus className="size-5" />
						{customListCount > 0 ? (
							<span className="text-sm">Lists · {customListCount}</span>
						) : null}
					</button>

					{/* Share Button */}
					<button
						type="button"
						onClick={handleShare}
						className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-(--border) bg-(--background-elevated) text-(--foreground) transition-all duration-150 hover:border-(--border-strong) hover:bg-(--background-subtle)"
						aria-label={shareSuccess ? "Copied to clipboard" : "Share"}
					>
						{shareSuccess ? (
							<Check className="size-5 text-success" />
						) : (
							<Share2 className="size-5" />
						)}
					</button>
				</div>
			</div>

			<NoteDialog
				open={noteDialogOpen}
				onOpenChange={setNoteDialogOpen}
				mediaType={mediaType}
				mediaId={mediaId}
				seasonNumber={seasonNumber}
				episodeNumber={episodeNumber}
			/>
			<ReviewDialog
				open={rateReviewDialogOpen}
				onOpenChange={setRateReviewDialogOpen}
				mediaType={mediaType}
				mediaId={mediaId}
				seasonNumber={seasonNumber}
				episodeNumber={episodeNumber}
				review={editingReview}
				onNewReview={() => setEditingReview(undefined)}
				includeRating
			/>
			{/* The Box set text belongs to one title, so the next one starts empty. */}
			<AddToLibraryDialog
				key={[mediaType, mediaId, seasonNumber, episodeNumber].join(":")}
				open={libraryDialogOpen}
				onOpenChange={setLibraryDialogOpen}
				mediaType={mediaType}
				mediaId={mediaId}
				seasonNumber={seasonNumber}
				episodeNumber={episodeNumber}
			/>
			<ManageListsDialog
				open={listsDialogOpen}
				onOpenChange={setListsDialogOpen}
				returnFocusRef={listsReturnFocusRef}
				mediaType={mediaType}
				mediaId={mediaId}
				seasonNumber={seasonNumber}
				episodeNumber={episodeNumber}
			/>
		</>
	);
}
