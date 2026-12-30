import {
	reviewsControllerGetCanonicalReviewOptions,
	reviewsControllerGetMediaReviewsQueryKey,
	reviewsControllerGetReviewLikesOptions,
	reviewsControllerGetReviewLikesQueryKey,
	reviewsControllerLikeReviewMutation,
	reviewsControllerUnlikeReviewMutation,
} from "@opnshelf/api";
import { epochMs } from "@opnshelf/api/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { type Href, Link, Stack, useLocalSearchParams } from "expo-router";
import {
	ArrowRight,
	CalendarDays,
	Heart,
	Share2,
	User,
} from "lucide-react-native";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	Share,
	View,
} from "react-native";
import { SpoilerShield } from "@/components/reviews/SpoilerShield";
import { Markdown } from "@/components/ui/Markdown";
import { ReviewsSkeleton } from "@/components/ui/skeletons";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { mediaHref } from "@/lib/media-href";
import { posthog } from "@/lib/posthog";
import { formatLongDate, posterUrl, tmdbImageSource } from "@/lib/tmdb";
import { webReviewUrl } from "@/lib/web-url";
import { useThemeColors } from "@/theme/colors";

/**
 * The full review, on its own page — where "Read more" in any review list lands.
 * Resolved by {handle}/{rkey} via the same canonical endpoint the web review
 * page uses, and rendered unclamped.
 */
export default function ReviewDetailScreen() {
	const colors = useThemeColors();
	const { handle, rkey } = useLocalSearchParams<{
		handle: string;
		rkey: string;
	}>();

	const {
		data: review,
		isLoading,
		isError,
	} = useQuery({
		...reviewsControllerGetCanonicalReviewOptions({ path: { handle, rkey } }),
		enabled: Boolean(handle && rkey),
	});

	const poster = review ? posterUrl(review.posterPath) : undefined;
	const { user, isAuthenticated } = useAuth();
	const toast = useToast();
	const queryClient = useQueryClient();
	const likesQueryKey = reviewsControllerGetReviewLikesQueryKey({
		path: { reviewId: review?.id ?? "" },
	});
	const mediaReviewsKey = reviewsControllerGetMediaReviewsQueryKey({
		query: {
			mediaType: review?.mediaType ?? "movie",
			mediaId: review?.mediaId ?? "",
			seasonNumber: review?.seasonNumber,
			episodeNumber: review?.episodeNumber,
		},
	});
	const likesQuery = useQuery({
		...reviewsControllerGetReviewLikesOptions({
			path: { reviewId: review?.id ?? "" },
		}),
		enabled: Boolean(review?.id),
	});
	const { data: likes } = likesQuery;
	const invalidateLikes = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: likesQueryKey }),
			queryClient.invalidateQueries({ queryKey: mediaReviewsKey }),
		]);
	const likeMutation = useMutation({
		mutationKey: ["reviews", review?.id, "like"],
		...reviewsControllerLikeReviewMutation(),
		onSuccess: () => {
			posthog?.capture("review_liked", { source: "mobile" });
			return invalidateLikes();
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to like review",
			);
		},
	});
	const unlikeMutation = useMutation({
		mutationKey: ["reviews", review?.id, "unlike"],
		...reviewsControllerUnlikeReviewMutation(),
		onSuccess: invalidateLikes,
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to unlike review",
			);
		},
	});
	const isLikePending = likeMutation.isPending || unlikeMutation.isPending;
	const canLike =
		isAuthenticated &&
		user?.did !== review?.author.did &&
		likesQuery.isSuccess &&
		!likesQuery.isFetching;
	const handleToggleLike = () => {
		if (!review || !canLike || isLikePending) return;
		if (likes?.hasLiked)
			unlikeMutation.mutate({ path: { reviewId: review.id } });
		else likeMutation.mutate({ path: { reviewId: review.id } });
	};
	const handleShare = () => {
		if (!review) return;
		// message carries the URL (Android ignores the `url` field).
		Share.share({
			message: webReviewUrl(review, review.author.did, rkey),
			title: review.reviewTitle,
		})
			.then((result) => {
				if (result.action === Share.sharedAction) {
					posthog?.capture("share_completed", { surface: "review_detail" });
				}
			})
			.catch(() => {});
	};

	const reviewedMediaHref = review
		? (mediaHref({
				mediaType: review.mediaType,
				mediaId: review.mediaId,
				seasonNumber: review.seasonNumber,
				episodeNumber: review.episodeNumber,
			}) as Href)
		: undefined;
	const mediaKind = review
		? review.mediaType === "episode"
			? `Episode · S${review.seasonNumber ?? 0}E${review.episodeNumber ?? 0}`
			: review.mediaType === "season"
				? `Season ${review.seasonNumber ?? 0}`
				: review.mediaType === "movie"
					? "Movie"
					: "Show"
		: "";

	return (
		<View className="flex-1 bg-background">
			<Stack.Screen
				options={{ headerShown: true, title: review?.reviewTitle ?? "Review" }}
			/>
			{isLoading ? (
				<View className="gap-4 p-4 pb-12">
					<ReviewsSkeleton rows={1} />
					{/* Review body lines. */}
					<View className="gap-2">
						<View className="h-3 w-full rounded bg-background-subtle" />
						<View className="h-3 w-full rounded bg-background-subtle" />
						<View className="h-3 w-full rounded bg-background-subtle" />
						<View className="h-3 w-2/3 rounded bg-background-subtle" />
					</View>
				</View>
			) : isError || !review ? (
				<ErrorState message="Couldn't load this review." />
			) : (
				<ScrollView
					className="flex-1"
					contentInsetAdjustmentBehavior="automatic"
					contentContainerClassName="gap-6 p-4 pb-12"
				>
					{reviewedMediaHref ? (
						<Link href={reviewedMediaHref} asChild>
							<Pressable
								className="flex-row gap-4 rounded-2xl border border-border bg-background-subtle p-4 active:opacity-80"
								style={{ borderCurve: "continuous" }}
							>
								{poster ? (
									<Image
										source={tmdbImageSource(poster)}
										style={{ width: 88, height: 132, borderRadius: 12 }}
										contentFit="cover"
									/>
								) : (
									<View className="h-[132px] w-[88px] rounded-xl bg-background" />
								)}
								<View className="flex-1 justify-center gap-2">
									<Text className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
										Review of
									</Text>
									<Text
										selectable
										className="font-display-bold text-foreground text-xl"
										numberOfLines={3}
									>
										{review.mediaTitle ?? "This title"}
									</Text>
									<Text className="text-muted-foreground text-sm">
										{mediaKind}
									</Text>
									<View className="mt-1 flex-row items-center gap-1">
										<Text className="font-medium text-accent-text text-sm">
											Explore title
										</Text>
										<ArrowRight color={colors.accent} size={16} />
									</View>
								</View>
							</Pressable>
						</Link>
					) : null}

					<View className="gap-3">
						<Text selectable className="text-display-2 text-foreground">
							{review.reviewTitle}
						</Text>
						<View className="flex-row items-center justify-between gap-3">
							<Link href={`/profile/${review.author.handle}` as Href} asChild>
								<Pressable className="min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70">
									<View className="size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-background-subtle">
										{review.author.avatar ? (
											<Image
												source={{ uri: review.author.avatar }}
												style={{ width: 28, height: 28 }}
												contentFit="cover"
											/>
										) : (
											<User color={colors.mutedForeground} size={15} />
										)}
									</View>
									{/* Not selectable: Android ignores numberOfLines' ellipsis on
									    selectable text and lets a clipped second line show. */}
									<Text
										className="shrink text-foreground text-sm"
										numberOfLines={1}
									>
										{review.author.displayName || review.author.handle}
									</Text>
								</Pressable>
							</Link>
							<Pressable
								onPress={handleToggleLike}
								disabled={!canLike || isLikePending}
								hitSlop={8}
								accessibilityRole="button"
								accessibilityLabel={
									likes?.hasLiked ? "Unlike review" : "Like review"
								}
								className="flex-row items-center gap-1 rounded-md py-1"
								style={{ opacity: canLike && !isLikePending ? 1 : 0.5 }}
							>
								{isLikePending ? (
									<ActivityIndicator size="small" color={colors.destructive} />
								) : (
									<Heart
										color={
											likes?.hasLiked
												? colors.destructive
												: colors.mutedForeground
										}
										fill={likes?.hasLiked ? colors.destructive : "transparent"}
										size={16}
									/>
								)}
								<Text
									className="text-sm"
									style={{
										color: likes?.hasLiked
											? colors.destructive
											: colors.mutedForeground,
									}}
								>
									{likes?.total ?? "—"}
								</Text>
							</Pressable>
							<Pressable
								onPress={handleShare}
								hitSlop={8}
								accessibilityRole="button"
								accessibilityLabel="Share review"
								className="flex-row items-center gap-1 rounded-md py-1"
							>
								<Share2 color={colors.mutedForeground} size={16} />
							</Pressable>
						</View>
						{/* Dates get their own row so they can wrap instead of squeezing the author out. */}
						<View className="flex-row items-start gap-1.5">
							<View className="h-4 justify-center">
								<CalendarDays color={colors.mutedForeground} size={14} />
							</View>
							<Text selectable className="shrink text-muted-foreground text-xs">
								{formatLongDate(review.createdAt)}
								{/* Same "(updated …)" note as the Web App, after a minute's grace. */}
								{epochMs(review.updatedAt) - epochMs(review.createdAt) > 60_000
									? ` (updated ${formatLongDate(review.updatedAt)})`
									: ""}
							</Text>
						</View>
					</View>

					{likesQuery.isError && (
						<View className="flex-row items-center gap-2">
							<Text className="text-muted-foreground text-sm">
								Couldn't load review likes.
							</Text>
							<Pressable
								accessibilityRole="button"
								accessibilityLabel="Retry loading review likes"
								onPress={() => void likesQuery.refetch()}
							>
								<Text className="text-accent-text text-sm">Try again</Text>
							</Pressable>
						</View>
					)}

					<SpoilerShield spoiler={review.spoiler} authorDid={review.author.did}>
						<Markdown value={review.markdown} />
					</SpoilerShield>
				</ScrollView>
			)}
		</View>
	);
}
