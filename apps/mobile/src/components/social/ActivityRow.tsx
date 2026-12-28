import {
	activityDayLabel,
	type FollowedActivityItemDto,
	latestActivityAt,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { Image } from "expo-image";
import { type Href, Link } from "expo-router";
import { Clock, User } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { StarRating } from "@/components/detail/StarRating";
import { PosterImage } from "@/components/media/PosterImage";
import { Text } from "@/components/ui/text";
import { mediaHref } from "@/lib/media-href";
import { backdropUrl, posterUrl } from "@/lib/tmdb";
import { useTwStyle } from "@/lib/use-tw-style";
import { useThemeColors } from "@/theme/colors";

/** Time only: the day comes from the feed's heading or the row's day label. */
export function formatActivityTime(
	iso: string,
	timeZone?: string,
	timeFormat?: "12h" | "24h",
): string {
	return formatInstant(iso, undefined, {
		timeZone,
		...(timeFormat ? { hour12: timeFormat === "12h" } : {}),
		hour: "numeric",
		minute: "2-digit",
	});
}

/** Route to the media detail for an activity item. */
export function activityMediaHref(activity: FollowedActivityItemDto): Href {
	// Branch on which id is present, not on the activity type: a review can
	// target a movie OR a show/season/episode (routing all reviews to the
	// movie page 404'd for show reviews).
	// Review activities carry reviewId so the detail screen scrolls to and
	// highlights that review (same deep-link the profile reviews list uses).
	const _q =
		activity.type === "review" && activity.reviewId
			? `?reviewId=${encodeURIComponent(activity.reviewId)}`
			: "";
	const reviewId =
		activity.type === "review" && activity.reviewId
			? activity.reviewId
			: undefined;
	if (activity.movieId) {
		return mediaHref({
			mediaType: "movie",
			mediaId: String(activity.movieId),
			mediaTitle: activity.title,
			reviewId,
		});
	}
	return mediaHref({
		mediaType:
			activity.seasonNumber === undefined
				? "show"
				: activity.episodeNumber === undefined
					? "season"
					: "episode",
		mediaId: String(activity.showId),
		mediaTitle: activity.showTitle,
		seasonNumber: activity.seasonNumber,
		episodeNumber: activity.episodeNumber,
		reviewId,
	});
}

/**
 * Compact activity row for the Home preview of the Activity Feed. Same anatomy
 * as the Social tab's `ActivityCard` (poster, actor + action sentence, optional
 * episode line and rating, timestamp) without the synopsis and inline actions.
 * The whole row taps through to the media page; the actor avatar and name win
 * their own taps to the profile. The container styling is supplied by the caller.
 */
export function ActivityRow({
	activity,
	episodes = [],
	review = activity.type === "review" ? activity : undefined,
	now,
	userTimezone,
	userTimeFormat,
	containerClassName = "flex-row items-start gap-3 p-4",
}: {
	activity: FollowedActivityItemDto;
	episodes?: FollowedActivityItemDto[];
	/** The Review merged with this Watch. */
	review?: FollowedActivityItemDto;
	now: number;
	userTimezone?: string;
	userTimeFormat?: "12h" | "24h";
	containerClassName?: string;
}) {
	const colors = useThemeColors();
	const avatarStyle = useTwStyle("size-7");
	const displayName =
		typeof activity.actor.displayName === "string"
			? activity.actor.displayName
			: undefined;
	const avatar =
		typeof activity.actor.avatar === "string"
			? activity.actor.avatar
			: undefined;
	const name = displayName || activity.actor.handle;

	const count = episodes.length || 1;
	const watched = review ? "watched and reviewed" : "watched";
	const activityAt = latestActivityAt(activity, review);
	const verb =
		activity.type === "movie"
			? watched
			: activity.type === "review"
				? "reviewed"
				: count > 1
					? `watched ${count} episodes of`
					: `${watched} an episode of`;
	const mediaTitle =
		activity.type === "episode" ? activity.showTitle : activity.title;
	const isMovieish = !!activity.movieId;
	const poster =
		posterUrl(activity.posterPath, "w185") ??
		backdropUrl(activity.backdropPath, "w780");
	const href = activityMediaHref(
		count > 1
			? { ...activity, seasonNumber: undefined, episodeNumber: undefined }
			: (review ?? activity),
	);

	const episodeLabel =
		count === 1 && activity.type === "episode"
			? [
					activity.seasonNumber != null && activity.episodeNumber != null
						? `S${activity.seasonNumber}E${activity.episodeNumber}`
						: undefined,
					activity.episodeName,
				]
					.filter(Boolean)
					.join(" - ")
			: undefined;

	return (
		<Link href={href} asChild>
			<Pressable className={containerClassName}>
				<View className="h-16 w-11 overflow-hidden rounded-md border border-border bg-background-subtle">
					<PosterImage url={poster} className="h-16 w-11" />
				</View>

				<View className="min-w-0 flex-1">
					<View className="flex-row items-center gap-2">
						<Link href={`/profile/${activity.actor.handle}` as const} asChild>
							<Pressable className="size-7 items-center justify-center overflow-hidden rounded-full bg-background-subtle">
								{avatar ? (
									<Image
										source={{ uri: avatar }}
										style={avatarStyle}
										contentFit="cover"
									/>
								) : (
									<User color={colors.mutedForeground} size={14} />
								)}
							</Pressable>
						</Link>
						<Text className="min-w-0 flex-1 text-foreground text-sm">
							<Link href={`/profile/${activity.actor.handle}` as const}>
								<Text className="font-semibold text-foreground text-sm">
									{name}
								</Text>
							</Link>
							<Text className="text-muted-foreground text-sm"> {verb} </Text>
							<Link href={href}>
								<Text className="font-medium text-foreground text-sm">
									{mediaTitle}
								</Text>
							</Link>
						</Text>
					</View>

					{episodeLabel ? (
						<Link href={href} asChild>
							<Pressable>
								<Text
									className="mt-1 font-semibold text-foreground text-sm"
									numberOfLines={1}
								>
									{episodeLabel}
								</Text>
							</Pressable>
						</Link>
					) : null}

					{review?.rating ? (
						<View className="mt-1">
							<StarRating rating={review.rating} size={14} />
						</View>
					) : null}

					<View className="mt-1 flex-row items-center gap-1.5">
						<Clock color={colors.mutedForeground} size={12} />
						<Text className="text-muted-foreground text-xs">
							{activityDayLabel(userTimezone, now, "short")(activityAt).label}
							{", "}
							{formatActivityTime(activityAt, userTimezone, userTimeFormat)}
						</Text>
					</View>
				</View>

				<View className="shrink-0 rounded-full bg-background-subtle px-2 py-0.5">
					<Text className="font-medium text-muted-foreground text-xs">
						{isMovieish ? "Movie" : "TV"}
					</Text>
				</View>
			</Pressable>
		</Link>
	);
}
