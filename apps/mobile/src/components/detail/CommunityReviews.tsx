import {
	type MediaReviewItemDto,
	reviewsControllerGetMediaReviewsOptions,
	reviewsControllerGetMediaReviewsQueryKey,
	reviewsControllerGetReviewLikesQueryKey,
	reviewsControllerLikeReviewMutation,
	reviewsControllerUnlikeReviewMutation,
} from "@opnshelf/api";
import { nowMs } from "@opnshelf/api/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { type Href, Link } from "expo-router";
import { Heart, Pencil, Plus, Share2, Trash2, User } from "lucide-react-native";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { ViewInstance } from "react-native";
import {
	ActivityIndicator,
	type LayoutChangeEvent,
	Pressable,
	type ScrollViewInstance,
	Share,
	View,
} from "react-native";
import { ReviewEditorSheet } from "@/components/detail/ReviewEditorSheet";
import { StarRating } from "@/components/detail/StarRating";
import { ReviewBody } from "@/components/ReviewBody";
import { SpoilerShield } from "@/components/reviews/SpoilerShield";
import { ReviewsSkeleton } from "@/components/ui/skeletons";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { posthog } from "@/lib/posthog";
import { useReview } from "@/lib/use-review";
import { useTwStyle } from "@/lib/use-tw-style";
import { useThemeColors } from "@/theme/colors";

interface CommunityReviewsProps {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

function resolveMediaType(
	mediaType: "movie" | "show",
	seasonNumber?: number,
	episodeNumber?: number,
): "movie" | "show" | "season" | "episode" {
	if (episodeNumber != null) return "episode";
	if (seasonNumber != null) return "season";
	return mediaType;
}

/**
 * Like / unlike toggle for review cards, mirroring web's `useToggleReviewLike`.
 * Both mutations refresh the media reviews and detail likes queries so the
 * count and viewer state agree after a toggle.
 */
function useToggleReviewLike({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: CommunityReviewsProps) {
	const queryClient = useQueryClient();
	const toast = useToast();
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
			posthog?.capture("review_liked", { source: "mobile" });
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
		isPending: likeMutation.isPending || unlikeMutation.isPending,
	};
}

function ReviewCard({
	review,
	avatarStyle,
	isOwn,
	highlighted,
	onToggleLike,
	likePending,
	canLike,
	onEdit,
	onDelete,
	isDeleting,
	shareUrl,
}: {
	review: MediaReviewItemDto;
	avatarStyle: ReturnType<typeof useTwStyle>;
	isOwn: boolean;
	highlighted?: boolean;
	onToggleLike: () => void;
	likePending: boolean;
	canLike: boolean;
	onEdit: () => void;
	onDelete: () => void;
	isDeleting: boolean;
	/** Public web URL for this review; omitted when the media URL is unknown. */
	shareUrl?: string;
}) {
	const colors = useThemeColors();
	const displayName = review.userDisplayName || review.userHandle;
	const body = review.markdown || review.description || "";
	const isLiked = review.hasLiked;

	const onShare = () => {
		if (!shareUrl) return;
		// message carries the URL (Android ignores the `url` field).
		Share.share({ message: shareUrl, title: review.reviewTitle })
			.then((result) => {
				if (result.action === Share.sharedAction) {
					posthog?.capture("share_completed", { surface: "review_card" });
				}
			})
			.catch(() => {});
	};

	return (
		<View
			className={
				highlighted
					? "gap-3 rounded-xl border-2 border-primary bg-card p-3"
					: isOwn
						? "gap-3 rounded-xl border border-primary/40 bg-card p-3"
						: "gap-3 rounded-xl border border-border bg-card p-3"
			}
		>
			<View className="flex-row items-center gap-3">
				<Link href={`/profile/${review.userHandle}` as Href} asChild>
					<Pressable className="min-w-0 flex-1 flex-row items-center gap-3">
						<View className="size-10 items-center justify-center overflow-hidden rounded-full bg-background-subtle">
							{review.userAvatar ? (
								<Image
									source={{ uri: review.userAvatar }}
									style={avatarStyle}
									contentFit="cover"
								/>
							) : (
								<User color={colors.mutedForeground} size={18} />
							)}
						</View>
						<View className="min-w-0 flex-1">
							<View className="flex-row items-center gap-2">
								<Text
									className="shrink font-medium text-foreground text-sm"
									numberOfLines={1}
								>
									{displayName}
								</Text>
								{isOwn ? (
									<View className="rounded-full bg-primary/20 px-1.5 py-0.5">
										<Text className="font-medium text-[10px] text-accent-text">
											Your review
										</Text>
									</View>
								) : null}
							</View>
							<Text className="text-muted-foreground text-xs" numberOfLines={1}>
								@{review.userHandle}
							</Text>
						</View>
					</Pressable>
				</Link>
				{review.authorRating != null && review.authorRating > 0 ? (
					<StarRating rating={review.authorRating} size={14} />
				) : null}
			</View>

			{review.reviewTitle ? (
				<Text className="font-display-semibold text-base text-foreground">
					{review.reviewTitle}
				</Text>
			) : null}

			{body ? (
				<SpoilerShield spoiler={review.spoiler} authorDid={review.userDid}>
					<ReviewBody
						markdown={body}
						href={`/reviews/${review.userHandle}/${review.rkey}` as Href}
					/>
				</SpoilerShield>
			) : null}

			<View className="flex-row items-center gap-1">
				{isOwn ? (
					<>
						<Pressable
							hitSlop={6}
							onPress={onEdit}
							className="flex-row items-center gap-1.5 rounded-md px-2 py-1"
						>
							<Pencil color={colors.mutedForeground} size={15} />
							<Text className="text-muted-foreground text-sm">Edit</Text>
						</Pressable>
						<Pressable
							hitSlop={6}
							onPress={onDelete}
							disabled={isDeleting}
							className="flex-row items-center gap-1.5 rounded-md px-2 py-1"
							style={{ opacity: isDeleting ? 0.5 : 1 }}
						>
							<Trash2 color={colors.destructive} size={15} />
							<Text className="text-sm" style={{ color: colors.destructive }}>
								Delete
							</Text>
						</Pressable>
					</>
				) : (
					<Pressable
						onPress={onToggleLike}
						accessibilityRole="button"
						accessibilityLabel={isLiked ? "Unlike review" : "Like review"}
						disabled={!canLike || likePending}
						hitSlop={8}
						className="flex-row items-center gap-1.5 rounded-md py-1 pr-2"
						style={{ opacity: !canLike || likePending ? 0.5 : 1 }}
					>
						{likePending ? (
							<ActivityIndicator size="small" color={colors.destructive} />
						) : (
							<Heart
								color={isLiked ? colors.destructive : colors.mutedForeground}
								fill={isLiked ? colors.destructive : "transparent"}
								size={16}
							/>
						)}
						<Text
							className="text-sm"
							style={{
								color: isLiked ? colors.destructive : colors.mutedForeground,
							}}
						>
							{review.likeCount}
						</Text>
					</Pressable>
				)}
				{shareUrl ? (
					<Pressable
						hitSlop={6}
						onPress={onShare}
						accessibilityRole="button"
						accessibilityLabel="Share review"
						className="flex-row items-center gap-1.5 rounded-md px-2 py-1"
					>
						<Share2 color={colors.mutedForeground} size={15} />
					</Pressable>
				) : null}
			</View>
		</View>
	);
}

/**
 * The single reviews section on a media detail screen. Mirrors the web
 * `CommunityReviews`: one list with the current user's own reviews first (badged
 * and editable/deletable) followed by everyone else's (likeable), plus a "Write"
 * action that opens the review editor. Uses the same `reviewsControllerGetMediaReviews`
 * query; writes go through `useReview`.
 */
export function CommunityReviews({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	scrollRef,
	onFocusReview,
	focusReviewId,
	mediaWebUrl,
}: CommunityReviewsProps & {
	/** Parent ScrollView, so a deep-linked review can be scrolled into view. */
	scrollRef?: RefObject<ScrollViewInstance | null>;
	/** Virtualized parents own scrolling to their review footer. */
	onFocusReview?: (section: ViewInstance) => void;
	/** Review to scroll to + highlight (from a `?reviewId=` deep link). */
	focusReviewId?: string;
	/**
	 * Public web URL of this media page (from `webMediaUrl`). Reviews share as
	 * that page with the review reader open, so sharing needs it; without it the
	 * share action is hidden.
	 */
	mediaWebUrl?: string;
}) {
	const colors = useThemeColors();
	const { user, isAuthenticated } = useAuth();
	const avatarStyle = useTwStyle("size-10");
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const { data, isLoading } = useQuery({
		...reviewsControllerGetMediaReviewsOptions({
			query: {
				mediaType: resolvedMediaType,
				mediaId,
				seasonNumber,
				episodeNumber,
			},
		}),
		enabled: !!mediaId,
	});

	const { likeReview, unlikeReview, isPending } = useToggleReviewLike({
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});

	const {
		createReview,
		updateReview,
		deleteReview,
		isSavingReview,
		isDeletingReview,
	} = useReview({ mediaType, mediaId, seasonNumber, episodeNumber });

	const [editorVisible, setEditorVisible] = useState(false);
	const [editing, setEditing] = useState<MediaReviewItemDto | null>(null);

	// Own reviews first, then everyone else's — same ordering as web.
	const allReviews = data?.items ?? [];
	const ownReviews = allReviews.filter((r) => r.userDid === user?.did);
	const otherReviews = allReviews.filter((r) => r.userDid !== user?.did);
	const ordered = [...ownReviews, ...otherReviews];

	// Deep-link scroll: when arriving via `?reviewId=`, pin the reviews section
	// into view. The page above (cast, providers, …) loads async and shifts this
	// section's offset, so we re-scroll on each relayout for a short window, then
	// release control back to the user.
	const sectionY = useRef(0);
	const pinUntil = useRef(0);
	const hasFocusReview =
		focusReviewId != null && ordered.some((r) => r.id === focusReviewId);

	useEffect(() => {
		if (focusReviewId) pinUntil.current = nowMs() + 2500;
	}, [focusReviewId]);

	const sectionRef = useRef<ViewInstance>(null);
	const handleSectionLayout = (e: LayoutChangeEvent) => {
		sectionY.current = e.nativeEvent.layout.y;
		if (hasFocusReview && nowMs() < pinUntil.current) {
			if (onFocusReview && sectionRef.current) {
				onFocusReview(sectionRef.current);
				return;
			}
			scrollRef?.current?.scrollTo({
				y: Math.max(0, sectionY.current - 12),
				animated: true,
			});
		}
	};

	const openCreate = () => {
		setEditing(null);
		setEditorVisible(true);
	};
	const openEdit = (review: MediaReviewItemDto) => {
		setEditing(review);
		setEditorVisible(true);
	};
	const handleSave = (input: {
		title: string;
		markdown: string;
		spoiler: boolean;
		mirrorToBlog: boolean;
		postToBluesky: boolean;
	}) => {
		if (editing) updateReview(editing.id, input);
		else createReview(input);
		setEditorVisible(false);
	};
	const handleDeleteFromEditor = () => {
		if (editing) deleteReview(editing.id);
		setEditorVisible(false);
	};

	return (
		<View
			ref={sectionRef}
			className="gap-3 px-4"
			onLayout={handleSectionLayout}
		>
			<View className="flex-row items-center justify-between">
				<Text className="text-display-3 text-foreground">Reviews</Text>
				{isAuthenticated ? (
					<Pressable
						onPress={openCreate}
						className="flex-row items-center gap-1 rounded-lg border border-border px-3 py-1.5"
					>
						<Plus color={colors.mutedForeground} size={16} />
						<Text className="font-medium text-foreground text-sm">Write</Text>
					</Pressable>
				) : null}
			</View>

			{isLoading ? (
				<ReviewsSkeleton />
			) : ordered.length === 0 ? (
				<Text className="text-muted-foreground text-sm">
					{isAuthenticated
						? "No reviews yet. Be the first to share your thoughts."
						: "No reviews yet."}
				</Text>
			) : (
				<View className="gap-3">
					{ordered.map((review) => {
						const isOwn = review.userDid === user?.did;
						return (
							<ReviewCard
								key={review.id}
								review={review}
								avatarStyle={avatarStyle}
								isOwn={isOwn}
								highlighted={review.id === focusReviewId}
								canLike={isAuthenticated}
								likePending={isPending}
								onToggleLike={() => {
									if (!isAuthenticated) return;
									if (review.hasLiked) unlikeReview(review.id);
									else likeReview(review.id);
								}}
								onEdit={() => openEdit(review)}
								onDelete={() => deleteReview(review.id)}
								isDeleting={isDeletingReview}
								shareUrl={
									mediaWebUrl && review.reviewUrl
										? `${mediaWebUrl}?review=${encodeURIComponent(review.reviewUrl)}`
										: undefined
								}
							/>
						);
					})}
				</View>
			)}

			<ReviewEditorSheet
				visible={editorVisible}
				onDismiss={() => setEditorVisible(false)}
				isEditing={!!editing}
				initialTitle={editing?.reviewTitle ?? ""}
				initialMarkdown={editing?.markdown ?? ""}
				initialSpoiler={editing?.spoiler ?? false}
				initialMirrorToBlog={editing?.mirrorToBlog ?? true}
				onSave={handleSave}
				onDelete={editing ? handleDeleteFromEditor : undefined}
				isSaving={isSavingReview}
				isDeleting={isDeletingReview}
			/>
		</View>
	);
}
