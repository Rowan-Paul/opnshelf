import { usersControllerGetMySettingsOptions } from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Pencil, Save, StarOff, X } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LoadFailed } from "#/components/LoadFailed";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { useAuth } from "#/lib/auth-context";
import { useDialogOpening } from "#/lib/hooks/useDialogOpening";
import {
	useClearRating,
	useRating,
	useSetRating,
} from "#/lib/hooks/useRatings";
import { useCreateReview, useUpdateReview } from "#/lib/hooks/useReviews";
import { SubmitHotkey } from "#/lib/keyboard-shortcuts";
import type { MarkdownEditorHandle } from "./MarkdownEditor";
import StarRating from "./StarRating";

// The WYSIWYG editor (Milkdown/ProseMirror) is DOM-only and heavy, so it is
// lazy-loaded and rendered client-side only (see the `mounted` gate below).
const MarkdownEditor = lazy(() => import("./MarkdownEditor"));

const MAX_BODY_LENGTH = 20000;

export interface EditableReview {
	id: string;
	title: string;
	markdown: string;
	/** Current mirror state; defaults to on when unset (e.g. a fresh review). */
	mirrorToBlog?: boolean;
	/** Author-declared Spoiler Flag (ADR-0016): the body contains spoilers. */
	spoiler?: boolean;
}

interface ReviewDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	/** When set, the dialog edits this review; otherwise it creates a new one. */
	review?: EditableReview;
	onNewReview?: () => void;
	onSuccess?: () => void;
	/**
	 * Element id to scroll into view after a successful save, so the user lands
	 * on their freshly published review. Defaults to the community reviews
	 * section present on every media page; no-ops if no such element exists.
	 */
	scrollTargetId?: string;
	/** Include the current user's rating controls above the review composer. */
	includeRating?: boolean;
}

export function ReviewDialog({
	open,
	onOpenChange,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	review,
	onNewReview,
	onSuccess,
	scrollTargetId = "community-reviews",
	includeRating = false,
}: ReviewDialogProps) {
	const { user } = useAuth();
	const userDid = user?.did ?? "";

	const createMutation = useCreateReview({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const updateMutation = useUpdateReview({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const {
		data: ratingRecord,
		isError: isRatingError,
		refetch: refetchRating,
	} = useRating({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const setRatingMutation = useSetRating({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const clearRatingMutation = useClearRating({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});

	const [title, setTitle] = useState("");
	const [markdown, setMarkdown] = useState("");
	const dialogRef = useRef<HTMLDivElement>(null);
	const editorRef = useRef<MarkdownEditorHandle>(null);
	const [mirrorToBlog, setMirrorToBlog] = useState(true);
	const [spoiler, setSpoiler] = useState(false);
	const [postToBluesky, setPostToBluesky] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// Client-only gate: the editor cannot render during SSR.
	const [mounted, setMounted] = useState(false);

	// The mirror toggle only appears when the author has a blog configured.
	const { data: settings } = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: !!userDid,
	});
	const blogName =
		settings?.reviewsPublicationName ?? settings?.reviewsPublicationUri ?? null;
	const hasBlog =
		!!settings?.reviewsPublicationUri && settings.blogIntegrationEnabled;
	const hasBluesky = settings?.blueskyCrossPostEnabled === true;

	const isEditing = !!review;
	const isPending = createMutation.isPending || updateMutation.isPending;

	const startSave = useDialogOpening(open);

	useEffect(() => {
		setMounted(true);
	}, []);

	// Fill the form when the dialog opens or moves to another review, not when a
	// refetch updates the same one. The editor keeps its text then, so refilling
	// the other fields would mix two versions in one save.
	const reviewRef = useRef(review);
	reviewRef.current = review;
	const reviewId = review?.id;
	useEffect(() => {
		if (!open) return;
		const current =
			reviewRef.current?.id === reviewId ? reviewRef.current : undefined;
		setTitle(current?.title ?? "");
		setMarkdown(current?.markdown ?? "");
		setMirrorToBlog(current?.mirrorToBlog ?? true);
		setSpoiler(current?.spoiler ?? false);
		setPostToBluesky(false);
		setError(null);
	}, [open, reviewId]);

	const resolvedMediaType =
		episodeNumber != null
			? "episode"
			: seasonNumber != null
				? "season"
				: mediaType;
	const rating = ratingRecord?.rating ?? 0;
	const rated = rating > 0;

	const handleRatingChange = (value: number) => {
		setRatingMutation.mutate({
			body: {
				mediaType: resolvedMediaType,
				mediaId,
				seasonNumber,
				episodeNumber,
				rating: value,
			},
		});
	};

	const handleClearRating = () => {
		if (!ratingRecord?.id) return;
		clearRatingMutation.mutate({ path: { ratingId: ratingRecord.id } });
	};

	const trimmedTitle = title.trim();
	// The WYSIWYG editor has no hard maxLength, so enforce the cap (counted on
	// the serialized markdown — what actually gets stored) here on save.
	const overLimit = markdown.length > MAX_BODY_LENGTH;

	const handleSave = () => {
		// The editor reports changes with a delay. Read it directly, so saving
		// right after typing keeps the last words.
		const body = editorRef.current?.getMarkdown() ?? markdown;
		const trimmedBody = body.trim();
		if (!trimmedTitle) {
			setError("Give your review a title before publishing.");
			return;
		}
		if (!trimmedBody) {
			setError("Write your review before publishing.");
			return;
		}
		if (body.length > MAX_BODY_LENGTH) {
			setError("Your review is over the 20,000 character limit.");
			return;
		}
		setError(null);

		// A save that finishes after the dialog closed or reopened leaves it
		// alone: no closing the newer opening, no scrolling the page.
		const isCurrent = startSave();
		const closeOnSuccess = () => {
			onSuccess?.();
			if (!isCurrent()) return;
			onOpenChange(false);
			if (scrollTargetId) {
				// Defer so the dialog can start closing and the list can render the
				// new review before we scroll to it.
				requestAnimationFrame(() => {
					document
						.getElementById(scrollTargetId)
						?.scrollIntoView({ behavior: "smooth", block: "start" });
				});
			}
		};

		if (isEditing && review) {
			updateMutation.mutate(
				{
					path: { reviewId: review.id },
					body: {
						title: trimmedTitle,
						markdown: trimmedBody,
						mirrorToBlog,
						spoiler,
					},
				},
				{ onSuccess: closeOnSuccess },
			);
			return;
		}

		createMutation.mutate(
			{
				body: {
					mediaType: resolvedMediaType,
					mediaId,
					seasonNumber,
					episodeNumber,
					title: trimmedTitle,
					markdown: trimmedBody,
					mirrorToBlog,
					spoiler,
					postToBluesky,
				},
			},
			{ onSuccess: closeOnSuccess },
		);
	};

	const startNewReview = () => {
		const dirty =
			title !== (review?.title ?? "") ||
			markdown !== (review?.markdown ?? "") ||
			spoiler !== (review?.spoiler ?? false) ||
			mirrorToBlog !== (review?.mirrorToBlog ?? true);
		if (dirty && !window.confirm("Discard changes and start a new review?"))
			return;
		onNewReview?.();
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				ref={dialogRef}
				className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
			>
				<SubmitHotkey
					target={dialogRef}
					enabled={open && !isPending}
					onSubmit={handleSave}
				/>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Pencil className="size-4 text-(--accent)" />
						{isEditing
							? "Edit Review"
							: includeRating
								? "Rate & Review"
								: "Write a Review"}
					</DialogTitle>
					<DialogDescription className="sr-only">
						Write a long-form review for this title. A title and review body are
						required.
					</DialogDescription>
				</DialogHeader>

				{includeRating && (
					<section className="rounded-lg border border-(--border) bg-(--background-subtle) p-4">
						<div className="mb-3 flex items-center justify-between">
							<div>
								<p className="font-medium text-sm">Your rating</p>
								<p className="text-(--foreground-muted) text-xs">
									Optional — save it without writing a review.
								</p>
							</div>
							{rated && (
								<button
									type="button"
									onClick={handleClearRating}
									disabled={clearRatingMutation.isPending}
									className="btn btn-ghost btn-sm gap-1 text-(--foreground-muted)"
								>
									{clearRatingMutation.isPending ? (
										<Loader2 className="size-3.5 animate-spin" />
									) : (
										<StarOff className="size-3.5" />
									)}
									Clear
								</button>
							)}
						</div>
						{/* `null` means unrated. Until the read answers, a click could
						    replace a Rating the User has not seen. */}
						{ratingRecord !== undefined ? (
							<div className="flex items-center justify-between gap-4">
								<StarRating value={rating} onChange={handleRatingChange} />
								<span className="shrink-0 font-medium text-(--foreground-muted) text-sm">
									{rated ? `${rating} /10` : "Not rated"}
								</span>
							</div>
						) : isRatingError ? (
							<LoadFailed
								message="Couldn’t load your rating."
								onRetry={() => void refetchRating()}
							/>
						) : (
							<output
								aria-label="Loading your rating"
								className="block h-5 w-32 animate-pulse rounded bg-(--background-elevated)"
							/>
						)}
					</section>
				)}

				<div className="space-y-1">
					<label
						htmlFor="review-title"
						className="text-(--foreground-muted) text-sm"
					>
						Title <span className="text-destructive">*</span>
					</label>
					<input
						id="review-title"
						value={title}
						onChange={(e) => {
							setTitle(e.target.value);
							setError(null);
						}}
						placeholder="Give your review a title"
						className="input text-sm"
						maxLength={300}
					/>
				</div>

				<span className="text-(--foreground-muted) text-sm">
					Review <span className="text-destructive">*</span>
				</span>

				{mounted ? (
					<Suspense
						fallback={
							<div className="input flex min-h-[238px] items-center justify-center">
								<Loader2 className="size-4 animate-spin text-(--foreground-muted)" />
							</div>
						}
					>
						<MarkdownEditor
							ref={editorRef}
							key={review?.id ?? "new"}
							value={review?.markdown ?? ""}
							onChange={(md) => {
								setMarkdown(md);
								setError(null);
							}}
						/>
					</Suspense>
				) : (
					<div className="input min-h-[238px]" />
				)}

				{error && (
					<p className="text-destructive text-sm" role="alert">
						{error}
					</p>
				)}

				<div>
					<label className="flex cursor-pointer items-start gap-2 text-sm">
						<input
							type="checkbox"
							checked={spoiler}
							onChange={(e) => setSpoiler(e.target.checked)}
							className="mt-0.5 size-4 accent-(--accent)"
						/>
						<span>Contains spoilers</span>
					</label>
					{spoiler && (
						<p className="mt-1 text-(--foreground-muted) text-xs">
							The title stays visible everywhere — keep spoilers in the body.
						</p>
					)}
				</div>

				{hasBlog && (
					<label className="flex cursor-pointer items-start gap-2 text-sm">
						<input
							type="checkbox"
							checked={mirrorToBlog}
							onChange={(e) => setMirrorToBlog(e.target.checked)}
							className="mt-0.5 size-4 accent-(--accent)"
						/>
						<span>
							Also publish to my blog
							{blogName ? (
								<span className="text-(--foreground-muted)"> ({blogName})</span>
							) : null}
						</span>
					</label>
				)}

				{!isEditing && hasBluesky && (
					<label className="flex cursor-pointer items-start gap-2 text-sm">
						<input
							type="checkbox"
							checked={postToBluesky}
							onChange={(event) => setPostToBluesky(event.target.checked)}
							className="mt-0.5 size-4 accent-(--accent)"
						/>
						<span>Also post on Bluesky</span>
					</label>
				)}

				<div className="flex items-center justify-between">
					<span
						className={`text-xs ${overLimit ? "text-destructive" : "text-(--foreground-subtle)"}`}
					>
						{markdown.length}/20000
					</span>
					<div className="flex flex-wrap justify-end gap-2">
						{isEditing && onNewReview ? (
							<button
								type="button"
								className="btn btn-ghost btn-sm"
								disabled={isPending}
								onClick={startNewReview}
							>
								New review
							</button>
						) : null}
						<button
							type="button"
							onClick={() => onOpenChange(false)}
							className="btn btn-secondary btn-sm gap-1"
						>
							<X className="size-3.5" />
							Cancel
						</button>
						<button
							type="button"
							onClick={handleSave}
							disabled={isPending}
							aria-busy={isPending}
							className="btn btn-primary btn-sm gap-1"
						>
							{isPending ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<Save className="size-3.5" />
							)}
							{isEditing ? "Save" : "Publish"}
						</button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
