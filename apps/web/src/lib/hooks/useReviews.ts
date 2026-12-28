import {
	type BlueskyCrossPostResultDto,
	requestAchievementCheck,
	reviewsControllerCreateReviewMutation,
	reviewsControllerDeleteReviewMutation,
	reviewsControllerGetMediaReviewsOptions,
	reviewsControllerGetMediaReviewsQueryKey,
	reviewsControllerGetReviewLikesOptions,
	reviewsControllerGetReviewLikesQueryKey,
	reviewsControllerGetUserReviewsInfiniteOptions,
	reviewsControllerGetUserReviewsOptions,
	reviewsControllerGetUserReviewsQueryKey,
	reviewsControllerLikeReviewMutation,
	reviewsControllerRetryBlueskyCrossPostMutation,
	reviewsControllerUnlikeReviewMutation,
	reviewsControllerUpdateReviewMutation,
} from "@opnshelf/api";
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { posthog } from "#/integrations/posthog/provider";

function resolveMediaType(
	mediaType: "movie" | "show",
	seasonNumber?: number,
	episodeNumber?: number,
) {
	return episodeNumber != null
		? "episode"
		: seasonNumber != null
			? "season"
			: mediaType;
}

interface UseMediaReviewsOptions {
	authorDid?: string;
	enabled?: boolean;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	/** Force this review into the response even if it ranks past the first page. */
	pinnedReviewId?: string;
}

export function useMediaReviews({
	authorDid,
	enabled = true,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	pinnedReviewId,
}: UseMediaReviewsOptions) {
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	return useQuery({
		...reviewsControllerGetMediaReviewsOptions({
			query: {
				mediaType: resolvedMediaType,
				mediaId,
				seasonNumber,
				episodeNumber,
				...(authorDid ? { authorDid } : {}),
				...(pinnedReviewId ? { pinnedReviewId } : {}),
			},
		}),
		enabled: enabled && !!mediaId,
	});
}

interface UseUserReviewsOptions {
	userDid: string;
	pageSize?: number;
}

/** First page of a user's reviews (Overview preview). */
export function useUserReviews({ userDid, pageSize }: UseUserReviewsOptions) {
	return useQuery({
		...reviewsControllerGetUserReviewsOptions({
			path: { userDid },
			query: { pageSize },
		}),
		enabled: !!userDid,
	});
}

/** A user's reviews accumulated page by page (Reviews page "Load more"). */
export function useInfiniteUserReviews({
	userDid,
	pageSize = 20,
}: UseUserReviewsOptions) {
	return useInfiniteQuery({
		...reviewsControllerGetUserReviewsInfiniteOptions({
			path: { userDid },
			query: { pageSize },
		}),
		initialPageParam: 1,
		getNextPageParam: (lastPage) =>
			lastPage.hasNextPage ? lastPage.page + 1 : undefined,
		enabled: !!userDid,
	});
}

interface UseReviewMutationOptions {
	userDid: string;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

/** Invalidate every query that lists this media item's or this user's reviews. */
function useReviewInvalidation({
	userDid,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseReviewMutationOptions) {
	const queryClient = useQueryClient();
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const mediaReviewsKey = reviewsControllerGetMediaReviewsQueryKey({
		query: {
			mediaType: resolvedMediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		},
	});

	// Path-only key: a prefix match that covers every page size and the
	// infinite cache alike.
	const userReviewsKey = reviewsControllerGetUserReviewsQueryKey({
		path: { userDid },
	});

	return () => {
		queryClient.invalidateQueries({ queryKey: mediaReviewsKey });
		queryClient.invalidateQueries({ queryKey: userReviewsKey });
		requestAchievementCheck();
	};
}

export function useCreateReview(options: UseReviewMutationOptions) {
	const invalidate = useReviewInvalidation(options);
	const resolvedMediaType = resolveMediaType(
		options.mediaType,
		options.seasonNumber,
		options.episodeNumber,
	);

	const retryMutation = useMutation({
		mutationKey: ["reviews", "blueskyCrossPost", "retry"],
		...reviewsControllerRetryBlueskyCrossPostMutation(),
	});

	const showBlueskyResult = (
		result: BlueskyCrossPostResultDto,
		reviewId: string,
	): void => {
		if (result.status === "posted" && result.url) {
			toast.success("Posted to Bluesky", {
				action: {
					label: "View post",
					onClick: () => {
						window.open(result.url, "_blank", "noopener,noreferrer");
					},
				},
			});
			return;
		}
		if (result.status === "failed") {
			toast.error("Couldn't post to Bluesky", {
				action: {
					label: "Retry",
					onClick: () =>
						retryMutation.mutate(
							{ path: { reviewId } },
							{
								onSuccess: (retryResult) =>
									showBlueskyResult(retryResult, reviewId),
								onError: () =>
									showBlueskyResult({ status: "failed" }, reviewId),
							},
						),
				},
			});
		}
	};

	return useMutation({
		mutationKey: [
			"reviews",
			resolvedMediaType,
			options.mediaId,
			options.seasonNumber ?? 0,
			options.episodeNumber ?? 0,
			"create",
		],
		...reviewsControllerCreateReviewMutation(),
		onSuccess: (data, variables) => {
			posthog.capture("review_published", {
				media_type: resolvedMediaType,
				spoiler: !!variables.body.spoiler,
				mirror_requested: !!variables.body.mirrorToBlog,
				shared_to_bluesky: data.blueskyCrossPost.status === "posted",
			});
			toast.success("Review published");
			showBlueskyResult(data.blueskyCrossPost, data.id);
			invalidate();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to publish review",
			);
		},
	});
}

export function useUpdateReview(options: UseReviewMutationOptions) {
	const invalidate = useReviewInvalidation(options);
	const resolvedMediaType = resolveMediaType(
		options.mediaType,
		options.seasonNumber,
		options.episodeNumber,
	);

	return useMutation({
		mutationKey: [
			"reviews",
			resolvedMediaType,
			options.mediaId,
			options.seasonNumber ?? 0,
			options.episodeNumber ?? 0,
			"update",
		],
		...reviewsControllerUpdateReviewMutation(),
		onSuccess: () => {
			toast.success("Review updated");
			invalidate();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to update review",
			);
		},
	});
}

export function useDeleteReview(options: UseReviewMutationOptions) {
	const invalidate = useReviewInvalidation(options);
	const resolvedMediaType = resolveMediaType(
		options.mediaType,
		options.seasonNumber,
		options.episodeNumber,
	);

	return useMutation({
		mutationKey: [
			"reviews",
			resolvedMediaType,
			options.mediaId,
			options.seasonNumber ?? 0,
			options.episodeNumber ?? 0,
			"delete",
		],
		...reviewsControllerDeleteReviewMutation(),
		onSuccess: () => {
			toast.success("Review deleted");
			invalidate();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to delete review",
			);
		},
	});
}

interface UseReviewLikesOptions {
	reviewId: string;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

export function useReviewLikes({
	reviewId,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseReviewLikesOptions) {
	const queryClient = useQueryClient();
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const likesQuery = useQuery({
		...reviewsControllerGetReviewLikesOptions({
			path: { reviewId },
		}),
		enabled: !!reviewId,
	});

	const mediaReviewsKey = reviewsControllerGetMediaReviewsQueryKey({
		query: {
			mediaType: resolvedMediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		},
	});

	const invalidateLikes = () =>
		Promise.all([
			queryClient.invalidateQueries({
				queryKey: reviewsControllerGetReviewLikesQueryKey({
					path: { reviewId },
				}),
			}),
			queryClient.invalidateQueries({ queryKey: mediaReviewsKey }),
		]);

	const likeMutation = useMutation({
		mutationKey: ["reviews", reviewId, "like"],
		...reviewsControllerLikeReviewMutation(),
		onSuccess: () => {
			posthog.capture("review_liked", { source: "web" });
			return invalidateLikes();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to like review",
			);
		},
	});

	const unlikeMutation = useMutation({
		mutationKey: ["reviews", reviewId, "unlike"],
		...reviewsControllerUnlikeReviewMutation(),
		onSuccess: () => {
			return invalidateLikes();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to unlike review",
			);
		},
	});

	return {
		...likesQuery,
		likeReview: () => likeMutation.mutate({ path: { reviewId } }),
		unlikeReview: () => unlikeMutation.mutate({ path: { reviewId } }),
		isLikePending: likeMutation.isPending,
		isUnlikePending: unlikeMutation.isPending,
	};
}

/**
 * Like/unlike one review from a user's profile Reviews page. Refreshes that
 * author's review lists (which carry `likeCount`/`hasLiked`) and the review's
 * own likes query, so its Review page agrees.
 */
export function useUserReviewLike({
	reviewId,
	authorDid,
}: {
	reviewId: string;
	authorDid: string;
}) {
	const queryClient = useQueryClient();

	const invalidate = () => {
		queryClient.invalidateQueries({
			queryKey: reviewsControllerGetUserReviewsQueryKey({
				path: { userDid: authorDid },
			}),
		});
		queryClient.invalidateQueries({
			queryKey: reviewsControllerGetReviewLikesQueryKey({
				path: { reviewId },
			}),
		});
	};

	const likeMutation = useMutation({
		mutationKey: ["reviews", reviewId, "like"],
		...reviewsControllerLikeReviewMutation(),
		onSuccess: () => {
			posthog.capture("review_liked", { source: "web" });
			invalidate();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to like review",
			);
		},
	});

	const unlikeMutation = useMutation({
		mutationKey: ["reviews", reviewId, "unlike"],
		...reviewsControllerUnlikeReviewMutation(),
		onSuccess: invalidate,
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to unlike review",
			);
		},
	});

	return {
		likeReview: () => likeMutation.mutate({ path: { reviewId } }),
		unlikeReview: () => unlikeMutation.mutate({ path: { reviewId } }),
		isPending: likeMutation.isPending || unlikeMutation.isPending,
	};
}

interface UseToggleReviewLikeOptions {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

export function useToggleReviewLike({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseToggleReviewLikeOptions) {
	const queryClient = useQueryClient();
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const mediaReviewsKey = reviewsControllerGetMediaReviewsQueryKey({
		query: {
			mediaType: resolvedMediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		},
	});

	const invalidateLikes = (reviewId: string) =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: mediaReviewsKey }),
			queryClient.invalidateQueries({
				queryKey: reviewsControllerGetReviewLikesQueryKey({
					path: { reviewId },
				}),
			}),
		]);

	const likeMutation = useMutation({
		mutationKey: [
			"reviews",
			resolvedMediaType,
			mediaId,
			seasonNumber ?? 0,
			episodeNumber ?? 0,
			"toggle-like",
		],
		...reviewsControllerLikeReviewMutation(),
		onSuccess: (_data, { path: { reviewId } }) => {
			posthog.capture("review_liked", { source: "web" });
			return invalidateLikes(reviewId);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to like review",
			);
		},
	});

	const unlikeMutation = useMutation({
		mutationKey: [
			"reviews",
			resolvedMediaType,
			mediaId,
			seasonNumber ?? 0,
			episodeNumber ?? 0,
			"toggle-unlike",
		],
		...reviewsControllerUnlikeReviewMutation(),
		onSuccess: (_data, { path: { reviewId } }) => invalidateLikes(reviewId),
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to unlike review",
			);
		},
	});

	return {
		likeReview: (reviewId: string) =>
			likeMutation.mutate({ path: { reviewId } }),
		unlikeReview: (reviewId: string) =>
			unlikeMutation.mutate({ path: { reviewId } }),
		isLikePending: likeMutation.isPending,
		isUnlikePending: unlikeMutation.isPending,
	};
}
