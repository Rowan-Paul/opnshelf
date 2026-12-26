import {
	requestAchievementCheck,
	reviewsControllerDeleteReviewMutation,
	reviewsControllerGetUserReviewsQueryKey,
	slugifyName,
	type UserReviewDto,
	usersControllerGetPublicProfileOptions,
} from "@opnshelf/api";
import { formatInstant, NUMERIC_DATE } from "@opnshelf/api/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Loader2, Pencil, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import ConfirmDialog from "#/components/ConfirmDialog";
import { ContentState } from "#/components/ContentState";
import { ProfileContentCard } from "#/components/ProfileContentCard";
import { ReviewAuthorRating } from "#/components/ReviewAuthorRating";
import { ReviewBody } from "#/components/ReviewBody";
import { ReviewDialog } from "#/components/ReviewDialog";
import { ReviewLikeButton } from "#/components/ReviewLikeButton";
import { SpoilerShield } from "#/components/SpoilerShield";
import { useAuth } from "#/lib/auth-context";
import {
	useInfiniteUserReviews,
	useUserReviewLike,
} from "#/lib/hooks/useReviews";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";

export const Route = createFileRoute("/profile/$handle/reviews")({
	loader: async ({ context, params }) => {
		try {
			const profile = await context.queryClient.ensureQueryData(
				usersControllerGetPublicProfileOptions({
					path: { handle: params.handle },
				}),
			);
			return { profile };
		} catch {
			return { profile: null };
		}
	},
	head: ({ loaderData, match }) => {
		const name =
			loaderData?.profile?.displayName || loaderData?.profile?.handle || "User";
		return {
			meta: getPageMeta(
				{
					title: `${name}'s Reviews | Opnshelf`,
					description: `View ${name}'s reviews on Opnshelf.`,
					imageUrl: loaderData?.profile
						? getSharingImageUrl({
								handle: loaderData.profile.handle,
								view: "profile",
							})
						: undefined,
				},
				match.pathname,
			),
		};
	},
	component: ProfileReviewsPage,
});

function ProfileReviewsPage() {
	const { handle } = Route.useParams();
	const { user, isAuthenticated } = useAuth();

	const { data: profile } = useQuery({
		...usersControllerGetPublicProfileOptions({ path: { handle } }),
	});
	const userDid = profile?.did || "";
	const isOwner = user?.did === userDid;

	const {
		data,
		isLoading,
		isError,
		hasNextPage,
		isFetchingNextPage,
		fetchNextPage,
	} = useInfiniteUserReviews({ userDid });

	const reviews = data?.pages.flatMap((page) => page.items) ?? [];

	return (
		<div className="space-y-6">
			<h1 className="text-display-2">Reviews</h1>

			{isLoading ? (
				<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
					{[1, 2, 3, 4].map((i) => (
						<div key={i} className="card flex gap-4 p-4 sm:p-5">
							<div className="h-28 w-20 shrink-0 animate-pulse rounded-lg bg-(--background-subtle) sm:h-36 sm:w-24" />
							<div className="flex-1 space-y-2">
								<div className="h-4 w-3/4 animate-pulse rounded bg-(--background-subtle)" />
								<div className="h-3 w-1/2 animate-pulse rounded bg-(--background-subtle)" />
								<div className="h-3 w-full animate-pulse rounded bg-(--background-subtle)" />
							</div>
						</div>
					))}
				</div>
			) : isError && reviews.length === 0 ? (
				<ContentState variant="error" message="Couldn't load reviews." />
			) : reviews.length === 0 ? (
				<ContentState
					icon={Star}
					message={
						isOwner ? "You haven't reviewed anything yet." : "No reviews yet."
					}
				/>
			) : (
				<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
					{reviews.map((review) => (
						<ReviewCard
							key={review.id}
							review={review}
							isOwner={isOwner}
							isAuthenticated={isAuthenticated}
							userDid={userDid}
						/>
					))}
				</div>
			)}

			{hasNextPage && (
				<div className="flex justify-center">
					<button
						type="button"
						disabled={isFetchingNextPage}
						onClick={() => void fetchNextPage()}
						className="btn btn-secondary"
					>
						{isFetchingNextPage ? "Loading…" : "Load more"}
					</button>
				</div>
			)}
		</div>
	);
}

function ReviewCard({
	review,
	isOwner,
	isAuthenticated,
	userDid,
}: {
	review: UserReviewDto;
	isOwner: boolean;
	isAuthenticated: boolean;
	userDid: string;
}) {
	const queryClient = useQueryClient();
	const like = useUserReviewLike({ reviewId: review.id, authorDid: userDid });
	const [dialogOpen, setDialogOpen] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);

	const deleteMutation = useMutation({
		mutationKey: ["reviews", review.id, "delete"],
		...reviewsControllerDeleteReviewMutation(),
	});

	const baseMediaType =
		review.mediaType === "movie" ? "movie" : ("show" as const);

	const invalidateList = () =>
		queryClient.invalidateQueries({
			queryKey: reviewsControllerGetUserReviewsQueryKey({ path: { userDid } }),
		});

	const handleDelete = () => {
		deleteMutation.mutate(
			{ path: { reviewId: review.id } },
			{
				onSuccess: () => {
					setConfirmOpen(false);
					invalidateList();
					requestAchievementCheck();
				},
			},
		);
	};

	const showName = review.mediaTitle ?? "";
	const slug = slugifyName(showName);

	const href = (() => {
		if (review.mediaType === "movie") {
			return `/movies/${review.mediaId}/${slug}`;
		}
		if (review.mediaType === "show") {
			return `/shows/${review.mediaId}/${slug}`;
		}
		if (review.mediaType === "season") {
			return `/shows/${review.mediaId}/${slug}/seasons/${review.seasonNumber}`;
		}
		if (review.mediaType === "episode") {
			return `/shows/${review.mediaId}/${slug}/seasons/${review.seasonNumber}/episodes/${review.episodeNumber}`;
		}
		return "#";
	})();

	const posterUrl = review.posterPath
		? `https://image.tmdb.org/t/p/w300${review.posterPath}`
		: null;

	return (
		<>
			<ProfileContentCard
				posterUrl={posterUrl}
				to={href}
				hash={`review-${review.id}`}
				title={review.mediaLabel || "Unknown"}
				meta={formatInstant(review.createdAt, undefined, NUMERIC_DATE)}
				headerRight={
					isOwner ? (
						<div className="flex gap-1">
							<button
								type="button"
								onClick={() => setDialogOpen(true)}
								className="flex h-7 w-7 items-center justify-center rounded-md text-(--foreground-muted) transition-colors hover:bg-(--background-subtle) hover:text-(--accent-text)"
								aria-label="Edit review"
							>
								<Pencil className="size-3.5" />
							</button>
							<button
								type="button"
								onClick={() => setConfirmOpen(true)}
								disabled={deleteMutation.isPending}
								className="flex h-7 w-7 items-center justify-center rounded-md text-(--foreground-muted) transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
								aria-label="Delete review"
							>
								{deleteMutation.isPending ? (
									<Loader2 className="size-3.5 animate-spin" />
								) : (
									<Trash2 className="size-3.5" />
								)}
							</button>
						</div>
					) : undefined
				}
			>
				<ReviewAuthorRating rating={review.authorRating} />
				<p className="font-medium text-sm">{review.reviewTitle}</p>
				{review.markdown && (
					<div className="text-(--foreground-muted) text-sm leading-relaxed">
						{/* No explicit href: the whole card links to the review, so the
						    "Read more" shows as a cue. */}
						<SpoilerShield spoiler={review.spoiler} authorDid={userDid}>
							<ReviewBody markdown={review.markdown} />
						</SpoilerShield>
					</div>
				)}
				{/* Like toggle for visitors, matching Mobile; the owner can't like
				    their own review. Raised above the card's overlay link. */}
				{!isOwner && (
					<div className="relative z-[1] self-start">
						<ReviewLikeButton
							likeCount={review.likeCount}
							isLiked={review.hasLiked}
							canLike={isAuthenticated}
							isAuthenticated={isAuthenticated}
							isPending={like.isPending}
							onToggle={review.hasLiked ? like.unlikeReview : like.likeReview}
						/>
					</div>
				)}
			</ProfileContentCard>
			<ReviewDialog
				open={dialogOpen}
				onOpenChange={setDialogOpen}
				mediaType={baseMediaType}
				mediaId={review.mediaId}
				seasonNumber={review.seasonNumber ?? undefined}
				episodeNumber={review.episodeNumber ?? undefined}
				review={{
					id: review.id,
					title: review.reviewTitle,
					markdown: review.markdown,
					spoiler: review.spoiler,
				}}
				onSuccess={invalidateList}
			/>
			<ConfirmDialog
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title="Delete review?"
				description={
					<>
						This permanently deletes your review for{" "}
						<strong>{review.mediaLabel || "this title"}</strong> from your
						shelf. This action cannot be undone.
					</>
				}
				confirmLabel="Delete review"
				pendingLabel="Deleting..."
				onConfirm={handleDelete}
				isPending={deleteMutation.isPending}
			/>
		</>
	);
}
