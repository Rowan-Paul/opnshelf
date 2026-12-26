import {
	requestAchievementCheck,
	reviewsControllerDeleteReviewMutation,
	reviewsControllerGetUserReviewsInfiniteQueryKey,
	reviewsControllerGetUserReviewsQueryKey,
	reviewsControllerLikeReviewMutation,
	reviewsControllerUnlikeReviewMutation,
	reviewsControllerUpdateReviewMutation,
	type UserReviewDto,
} from "@opnshelf/api";
import { formatInstant, NUMERIC_DATE } from "@opnshelf/api/time";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { Heart, Pencil, Star, Trash2 } from "lucide-react-native";
import { ActivityIndicator, Pressable, View } from "react-native";
import { ReviewEditorSheet } from "@/components/detail/ReviewEditorSheet";
import { ProfileContentCard } from "@/components/profile/ProfileContentCard";
import { ProfileReviewRating } from "@/components/profile/ProfileReviewRating";
import { ReviewBody } from "@/components/ReviewBody";
import { SpoilerShield } from "@/components/reviews/SpoilerShield";
import { useDialog } from "@/components/ui/dialog";
import { canLoadMore, LoadMoreFooter } from "@/components/ui/load-more";
import { ReviewsSkeleton } from "@/components/ui/skeletons";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { mediaHref } from "@/lib/media-href";
import { posthog } from "@/lib/posthog";
import { useEndReached } from "@/lib/use-end-reached";
import { useInfiniteProfileReviews } from "@/lib/use-public-profile";
import { useSheetOpening } from "@/lib/use-sheet-opening";
import { useThemeColors } from "@/theme/colors";

/**
 * Reviews tab: the user's reviews, loaded page by page as the reader scrolls
 * (the enclosing screen's `EndReachedScrollView` drives it). Renders the
 * markdown body via the shared mobile Markdown renderer. The owner can edit
 * (review editor sheet) and delete each review, mirroring the web Reviews page.
 *
 * `showHeading` is off for the full-screen drill-down route, where the native
 * stack header already shows "Reviews" (avoids a duplicate title); it stays on
 * inside the tabbed profile hub where the section needs its own label.
 */
export function ReviewsTab({
	userDid,
	handle,
	isOwner,
	showHeading = true,
}: {
	userDid: string;
	handle: string;
	isOwner: boolean;
	showHeading?: boolean;
}) {
	const {
		data,
		isLoading,
		isError,
		fetchNextPage,
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
	} = useInfiniteProfileReviews(userDid);

	const reviews = data?.pages.flatMap((page) => page.items) ?? [];
	const loadMore = { hasNextPage, isFetchingNextPage, isFetchNextPageError };
	useEndReached(() => {
		if (canLoadMore(loadMore)) void fetchNextPage();
	});

	return (
		<View className="gap-4 px-4 pt-4 pb-12">
			{showHeading ? (
				<Text className="text-display-2 text-foreground">Reviews</Text>
			) : null}

			{isLoading ? (
				<ReviewsSkeleton />
			) : isError && reviews.length === 0 ? (
				<ErrorState message="Couldn't load reviews." />
			) : reviews.length === 0 ? (
				<EmptyState
					icon={Star}
					message={
						isOwner ? "You haven't reviewed anything yet." : "No reviews yet."
					}
				/>
			) : (
				<View className="gap-3">
					{reviews.map((review) => (
						<ReviewCard
							key={review.id}
							review={review}
							isOwner={isOwner}
							userDid={userDid}
							handle={handle}
						/>
					))}
				</View>
			)}

			<LoadMoreFooter
				{...loadMore}
				onRetry={() => void fetchNextPage()}
				skeleton={<ReviewsSkeleton rows={1} />}
			/>
		</View>
	);
}

function ReviewCard({
	review,
	isOwner,
	userDid,
	handle,
}: {
	review: UserReviewDto;
	isOwner: boolean;
	userDid: string;
	handle: string;
}) {
	const colors = useThemeColors();
	const { isAuthenticated } = useAuth();
	const { showDialog } = useDialog();
	const queryClient = useQueryClient();
	const toast = useToast();
	const editor = useSheetOpening();

	const updateMutation = useMutation({
		mutationKey: ["reviews", review.id, "update"],
		...reviewsControllerUpdateReviewMutation(),
	});
	const deleteMutation = useMutation({
		mutationKey: ["reviews", review.id, "delete"],
		...reviewsControllerDeleteReviewMutation(),
	});
	const likeMutation = useMutation({
		mutationKey: ["reviews", review.id, "like"],
		...reviewsControllerLikeReviewMutation(),
	});
	const unlikeMutation = useMutation({
		mutationKey: ["reviews", review.id, "unlike"],
		...reviewsControllerUnlikeReviewMutation(),
	});

	const invalidateList = () => {
		void queryClient.invalidateQueries({
			queryKey: reviewsControllerGetUserReviewsQueryKey({
				path: { userDid },
			}),
		});
		void queryClient.invalidateQueries({
			queryKey: reviewsControllerGetUserReviewsInfiniteQueryKey({
				path: { userDid },
			}),
		});
	};

	const handleSave = ({
		title,
		markdown,
		spoiler,
	}: {
		title: string;
		markdown: string;
		spoiler: boolean;
	}) => {
		// A save that finishes after a close or reopen leaves the sheet alone.
		const closeEditor = editor.closeIfCurrent();
		updateMutation.mutate(
			{ path: { reviewId: review.id }, body: { title, markdown, spoiler } },
			{
				onSuccess: () => {
					closeEditor();
					invalidateList();
					toast.success("Review saved");
				},
				onError: () => toast.error("Failed to save review"),
			},
		);
	};

	const performDelete = () => {
		deleteMutation.mutate(
			{ path: { reviewId: review.id } },
			{
				onSuccess: () => {
					invalidateList();
					requestAchievementCheck();
					toast.success("Review deleted");
				},
				onError: () => toast.error("Failed to delete review"),
			},
		);
	};

	const confirmDelete = () =>
		showDialog({
			title: "Delete review?",
			description: `This permanently deletes your review for "${review.mediaLabel || "this title"}". This can't be undone.`,
			actions: [
				{ label: "Cancel" },
				{ label: "Delete", variant: "destructive", onPress: performDelete },
			],
		});

	const toggleLike = () => {
		const mutation = review.hasLiked ? unlikeMutation : likeMutation;
		mutation.mutate(
			{ path: { reviewId: review.id } },
			{
				onSuccess: () => {
					if (!review.hasLiked) {
						posthog?.capture("review_liked", { source: "mobile" });
					}
					invalidateList();
				},
				onError: () =>
					toast.error(
						review.hasLiked
							? "Failed to unlike review"
							: "Failed to like review",
					),
			},
		);
	};

	return (
		<>
			<ProfileContentCard
				posterUrl={
					review.posterPath
						? `https://image.tmdb.org/t/p/w300${review.posterPath}`
						: undefined
				}
				href={mediaHref({ ...review, reviewId: review.id })}
				title={review.mediaLabel || "Unknown"}
				meta={formatInstant(review.createdAt, undefined, NUMERIC_DATE)}
				headerRight={
					isOwner ||
					(review.authorRating != null && review.authorRating > 0) ? (
						<View className="flex-row items-center gap-2">
							<ProfileReviewRating authorRating={review.authorRating} />
							{isOwner ? (
								<View className="flex-row gap-1">
									<Pressable
										accessibilityRole="button"
										accessibilityLabel="Edit review"
										hitSlop={8}
										onPress={editor.open}
										className="size-8 items-center justify-center rounded-md"
									>
										<Pencil color={colors.mutedForeground} size={16} />
									</Pressable>
									<Pressable
										accessibilityRole="button"
										accessibilityLabel="Delete review"
										hitSlop={8}
										disabled={deleteMutation.isPending}
										onPress={confirmDelete}
										className="size-8 items-center justify-center rounded-md"
									>
										{deleteMutation.isPending ? (
											<ActivityIndicator
												size="small"
												color={colors.destructive}
											/>
										) : (
											<Trash2 color={colors.destructive} size={16} />
										)}
									</Pressable>
								</View>
							) : null}
						</View>
					) : undefined
				}
			>
				{review.reviewTitle ? (
					<Text className="font-medium text-foreground text-sm">
						{review.reviewTitle}
					</Text>
				) : null}
				{review.markdown ? (
					<SpoilerShield spoiler={review.spoiler} authorDid={userDid}>
						<ReviewBody
							markdown={review.markdown}
							href={`/reviews/${handle}/${review.rkey}` as Href}
						/>
					</SpoilerShield>
				) : null}
				{!isOwner ? (
					<Pressable
						hitSlop={8}
						accessibilityRole="button"
						accessibilityLabel={
							review.hasLiked ? "Unlike review" : "Like review"
						}
						onPress={toggleLike}
						disabled={
							!isAuthenticated ||
							likeMutation.isPending ||
							unlikeMutation.isPending
						}
						className="flex-row items-center gap-1.5 self-start rounded-md py-1 pr-2"
						style={{
							opacity:
								!isAuthenticated ||
								likeMutation.isPending ||
								unlikeMutation.isPending
									? 0.5
									: 1,
						}}
					>
						{likeMutation.isPending || unlikeMutation.isPending ? (
							<ActivityIndicator size="small" color={colors.destructive} />
						) : (
							<Heart
								color={
									review.hasLiked ? colors.destructive : colors.mutedForeground
								}
								fill={review.hasLiked ? colors.destructive : "transparent"}
								size={16}
							/>
						)}
						<Text
							className="text-sm"
							style={{
								color: review.hasLiked
									? colors.destructive
									: colors.mutedForeground,
							}}
						>
							{review.likeCount}
						</Text>
					</Pressable>
				) : null}
			</ProfileContentCard>

			{isOwner ? (
				<ReviewEditorSheet
					visible={editor.visible}
					onDismiss={editor.close}
					isEditing
					initialTitle={review.reviewTitle ?? ""}
					initialMarkdown={review.markdown ?? ""}
					initialSpoiler={review.spoiler}
					onSave={handleSave}
					onDelete={() => {
						editor.close();
						confirmDelete();
					}}
					isSaving={updateMutation.isPending}
					isDeleting={deleteMutation.isPending}
				/>
			) : null}
		</>
	);
}
