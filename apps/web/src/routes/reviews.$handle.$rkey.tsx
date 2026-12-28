import {
	reviewPath,
	reviewsControllerGetCanonicalReviewOptions,
	slugifyName,
} from "@opnshelf/api";
import { epochMs } from "@opnshelf/api/time";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { ArrowLeft, CalendarDays } from "lucide-react";
import { UserAvatar } from "#/components/following/UserAvatar";
import { MarkdownContent } from "#/components/MarkdownContent";
import { ReviewLikeButton } from "#/components/ReviewLikeButton";
import { ShareButton } from "#/components/ShareButton";
import { SpoilerShield } from "#/components/SpoilerShield";
import { useAuth } from "#/lib/auth-context";
import { formatDate } from "#/lib/date-utils";
import { redirectDidLink } from "#/lib/did-link";
import { useReviewLikes } from "#/lib/hooks/useReviews";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";
import { useHydrated } from "#/lib/prompt-state";

export const Route = createFileRoute("/reviews/$handle/$rkey")({
	loader: async ({ context, params, location }) => {
		try {
			const review = await context.queryClient.ensureQueryData(
				reviewsControllerGetCanonicalReviewOptions({
					path: { handle: params.handle, rkey: params.rkey },
				}),
			);
			redirectDidLink(params.handle, review.author.handle, location);
			return { review };
		} catch (error) {
			if (
				typeof error === "object" &&
				error !== null &&
				("status" in error || "statusCode" in error) &&
				((error as Record<string, unknown>).status === 404 ||
					(error as Record<string, unknown>).statusCode === 404)
			) {
				throw notFound();
			}
			throw error;
		}
	},
	head: ({ loaderData, match }) => {
		const title = loaderData?.review.reviewTitle ?? "Review";
		const author =
			loaderData?.review.author.displayName ||
			loaderData?.review.author.handle ||
			"";
		return {
			meta: getPageMeta(
				{
					title: `${title} | Opnshelf`,
					description: loaderData?.review.spoiler
						? `A Review by ${author}. Contains spoilers.`
						: (loaderData?.review.description ??
							`A Review by ${author} on Opnshelf.`),
					imageUrl: loaderData?.review
						? getSharingImageUrl({
								handle: loaderData.review.author.handle,
								review: loaderData.review.rkey,
							})
						: undefined,
				},
				match.pathname,
			),
		};
	},
	component: CanonicalReviewPage,
});

/** Link back to the media page this review is about. */
function mediaHref(review: {
	mediaType: string;
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	mediaTitle?: string | null;
}): string {
	// The media title carries the show name as the first " — "-separated part.
	const baseName = review.mediaTitle?.split(" — ")[0] ?? "";
	const slug = slugifyName(baseName);
	switch (review.mediaType) {
		case "movie":
			return `/movies/${review.mediaId}/${slug}`;
		case "show":
			return `/shows/${review.mediaId}/${slug}`;
		case "season":
			return `/shows/${review.mediaId}/${slug}/seasons/${review.seasonNumber}`;
		case "episode":
			return `/shows/${review.mediaId}/${slug}/seasons/${review.seasonNumber}/episodes/${review.episodeNumber}`;
		default:
			return "/";
	}
}

function CanonicalReviewPage() {
	const { handle, rkey } = Route.useParams();
	const { review: loaderReview } = Route.useLoaderData();

	// Re-fetch on the client so the page stays fresh, but always fall back to the
	// SSR loader data so it renders fully when logged out / before hydration.
	const { data: liveReview } = useQuery({
		...reviewsControllerGetCanonicalReviewOptions({
			path: { handle, rkey },
		}),
	});
	const review = liveReview ?? loaderReview;

	// Likes load on the client only: `hasLiked` depends on the viewer, which
	// the SSR loader can't know.
	const { user, isAuthenticated } = useAuth();
	const {
		data: likes,
		likeReview,
		unlikeReview,
		isLikePending,
		isUnlikePending,
		isSuccess: likesLoaded,
		isFetching: likesFetching,
		isError: likesError,
		refetch: refetchLikes,
	} = useReviewLikes({
		reviewId: review.id,
		mediaType: review.mediaType === "movie" ? "movie" : "show",
		mediaId: review.mediaId,
		seasonNumber: review.seasonNumber,
		episodeNumber: review.episodeNumber,
	});
	// Mirrors Mobile: signed-in non-authors can toggle; everyone sees the count.
	const canLike =
		isAuthenticated &&
		user?.did !== review.author.did &&
		likesLoaded &&
		!likesFetching;

	const posterUrl = review.posterPath
		? `https://image.tmdb.org/t/p/w300${review.posterPath}`
		: null;
	const wasUpdated =
		epochMs(review.updatedAt) - epochMs(review.createdAt) > 60_000;
	// The server's timezone is not the reader's, so SSR and the hydrating
	// render both format in UTC; the reader's own timezone takes over after
	// mount. Otherwise a review posted near midnight hydrates with a
	// different day than the server rendered.
	const hydrated = useHydrated();
	const dateTimezone = hydrated ? undefined : "UTC";

	return (
		<article className="container-app py-6">
			<Link
				to={mediaHref(review)}
				className="mb-4 inline-flex items-center gap-1.5 text-(--foreground-muted) text-sm transition-colors hover:text-(--foreground)"
			>
				<ArrowLeft className="size-4" />
				{review.mediaTitle ?? "Back to media"}
			</Link>

			<div className="flex flex-col gap-6 sm:flex-row">
				{posterUrl && (
					<Link
						to={mediaHref(review)}
						className="block w-32 shrink-0 self-center sm:self-start"
					>
						<img
							src={posterUrl}
							alt={review.mediaLabel ?? review.reviewTitle}
							className="aspect-2/3 w-full rounded-lg border border-(--border) object-cover"
						/>
					</Link>
				)}

				<div className="min-w-0 flex-1">
					{/* Wraps so Like and Share drop below a long title instead of
					    running off a narrow screen. */}
					<div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
						<h1 className="min-w-0 text-display-2">{review.reviewTitle}</h1>
						{/* Share the media page with this review open rather than the bare
						    review page — it keeps a first-time visitor oriented. */}
						<div className="flex shrink-0 items-center gap-2">
							<ReviewLikeButton
								likeCount={likes?.total}
								isLiked={likes?.hasLiked ?? false}
								canLike={canLike}
								isAuthenticated={isAuthenticated}
								isPending={isLikePending || isUnlikePending}
								onToggle={likes?.hasLiked ? unlikeReview : likeReview}
							/>
							<ShareButton
								url={`${mediaHref(review)}?review=${encodeURIComponent(
									reviewPath(review.author.did, rkey),
								)}`}
								surface="review_page"
								className="btn btn-secondary btn-sm shrink-0 gap-1.5"
							/>
						</div>
					</div>

					{likesError && (
						<p className="mt-2 text-(--foreground-muted) text-sm">
							Couldn't load review likes.{" "}
							<button
								type="button"
								aria-label="Retry loading review likes"
								className="text-(--accent-text) underline"
								onClick={() => void refetchLikes()}
							>
								Try again
							</button>
						</p>
					)}

					<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-(--foreground-muted) text-sm">
						<Link
							to="/profile/$handle"
							params={{ handle: review.author.handle }}
							className="flex min-w-0 max-w-full items-center gap-2 transition-colors hover:text-(--foreground)"
						>
							<span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-(--border) bg-(--background-elevated)">
								<UserAvatar
									src={review.author.avatar ?? undefined}
									alt={review.author.displayName || review.author.handle}
									className="h-full w-full rounded-full"
								/>
							</span>
							<span className="truncate">
								{review.author.displayName || review.author.handle}
							</span>
						</Link>
						<span className="flex items-center gap-1.5">
							<CalendarDays className="size-4" />
							{formatDate(review.createdAt, dateTimezone)}
							{wasUpdated && (
								<span className="text-(--foreground-subtle)">
									(updated {formatDate(review.updatedAt, dateTimezone)})
								</span>
							)}
						</span>
					</div>

					<div className="mt-6 text-(--foreground)">
						<SpoilerShield
							spoiler={review.spoiler}
							authorDid={review.author.did}
						>
							<MarkdownContent markdown={review.markdown} />
						</SpoilerShield>
					</div>
				</div>
			</div>
		</article>
	);
}
