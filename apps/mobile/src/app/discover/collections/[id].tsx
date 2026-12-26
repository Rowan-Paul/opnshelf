import {
	getHttpStatus,
	type NotificationCollectionItemDto,
	notificationsControllerCollection,
	recapYear,
	type WatchRecapDto,
	yearInReviewPath,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { useQuery } from "@tanstack/react-query";
import { type Href, Link, Stack, useLocalSearchParams } from "expo-router";
import { Bookmark, Check } from "lucide-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PosterImage } from "@/components/media/PosterImage";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/lib/auth-context";
import { posterUrl } from "@/lib/tmdb";
import { useListMembership } from "@/lib/use-lists";

export default function NotificationCollectionScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const { user, isAuthenticated, isLoading: authLoading } = useAuth();
	const insets = useSafeAreaInsets();
	const query = useQuery({
		queryFn: async ({ signal }) =>
			(
				await notificationsControllerCollection({
					path: { id },
					signal,
					throwOnError: true,
				})
			).data,
		queryKey: ["notification-collection", user?.did, id],
		enabled: isAuthenticated && !!id,
		retry: (count, error) => getHttpStatus(error) !== 404 && count < 2,
	});
	const collection = isAuthenticated ? query.data : undefined;
	const reviewYear = collection?.recap ? recapYear(collection) : undefined;
	return (
		<ScrollView
			className="flex-1 bg-background"
			contentInsetAdjustmentBehavior="automatic"
			contentContainerStyle={{
				padding: 20,
				paddingBottom: insets.bottom + 24,
				gap: 24,
			}}
		>
			<Stack.Screen options={{ headerShown: true, title: "Discover" }} />
			{!authLoading && !isAuthenticated ? (
				<View className="gap-4">
					<Text className="text-display-2">Your notification collection</Text>
					<Text>
						Sign in to the account that received this notification, then open
						its link again.
					</Text>
					<Link href="/login" className="text-accent-text">
						Sign in
					</Link>
				</View>
			) : collection ? (
				<>
					<View className="gap-3">
						<Text selectable className="text-muted-foreground text-sm">
							{collection.periodStart === collection.periodEnd
								? formatDate(collection.periodStart)
								: `${formatDate(collection.periodStart)} – ${formatDate(collection.periodEnd)}`}
						</Text>
						<Text selectable className="font-display-bold text-3xl">
							{collection.heading}
						</Text>
						{collection.recap ? (
							<RecapSummary recap={collection.recap} />
						) : (
							<Text selectable className="text-muted-foreground">
								{collection.items.length}{" "}
								{collection.items.length === 1 ? "title" : "titles"} to explore.
								Find your next watch.
							</Text>
						)}
						{reviewYear && user ? (
							<Link
								href={yearInReviewPath(user.handle, reviewYear) as Href}
								asChild
							>
								<Button label={`See and share your ${reviewYear} in Review`} />
							</Link>
						) : null}
					</View>
					{collection.recap && collection.items.length > 0 && (
						<Text accessibilityRole="header" className="text-display-2">
							Your most-watched titles
						</Text>
					)}
					{collection.items.map((item) => (
						<CollectionItem key={item.path} item={item} />
					))}
				</>
			) : query.isError ? (
				<ErrorState
					title={
						getHttpStatus(query.error) === 404
							? "Collection unavailable"
							: "Couldn’t load this collection"
					}
					message={
						getHttpStatus(query.error) === 404
							? "Check that you’re signed in to the account that received this notification."
							: "Please try again."
					}
					onRetry={
						getHttpStatus(query.error) === 404
							? undefined
							: () => void query.refetch()
					}
				/>
			) : (
				<CollectionSkeleton />
			)}
		</ScrollView>
	);
}

function formatDate(date: string) {
	return formatInstant(`${date}T12:00:00Z`, "en", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});
}

function CollectionItem({ item }: { item: NotificationCollectionItemDto }) {
	const { memberships, toggle, isPending, isLoading, isLoadError, refetch } =
		useListMembership({
			mediaType: item.mediaType,
			mediaId: item.mediaId,
			seasonNumber: item.seasonNumber ?? undefined,
		});
	const isInWatchlist =
		memberships.find((list) => list.listSlug === "watchlist")?.isInList ??
		false;
	return (
		<View className="flex-row items-start gap-4 border-border border-b pb-6">
			<Link href={item.path as Href} asChild>
				<Pressable
					accessibilityLabel={`View ${item.title}`}
					style={{ width: 96 }}
				>
					<PosterImage
						url={posterUrl(item.posterPath)}
						className="aspect-2/3 w-full rounded-lg"
					/>
				</Pressable>
			</Link>
			<View className="min-w-0 flex-1 gap-3">
				<View className="gap-1">
					<Text selectable className="text-muted-foreground text-xs">
						{item.seasonNumber
							? `Season ${item.seasonNumber}`
							: item.mediaType === "movie"
								? "Movie"
								: "Show"}
						{item.watchCount !== undefined
							? ` · ${item.watchCount} ${item.mediaType === "show" ? "episode " : ""}${item.watchCount === 1 ? "Watch" : "Watches"}`
							: item.releaseDate
								? ` · ${formatDate(item.releaseDate)}`
								: " · Date unavailable"}
					</Text>
					<Link href={item.path as Href}>
						<Text selectable className="font-display-bold text-xl">
							{item.title}
						</Text>
					</Link>
				</View>
				{item.overview ? (
					<Text
						selectable
						numberOfLines={4}
						className="text-muted-foreground text-sm leading-5"
					>
						{item.overview}
					</Text>
				) : null}
				<Link
					href={item.path as Href}
					className="text-foreground text-sm underline"
				>
					View details
				</Link>
				{item.watchCount === undefined && (
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={
							isLoadError
								? "Couldn’t load your Watchlist. Try again"
								: isLoading
									? `${item.title}, loading Watchlist`
									: `${isInWatchlist ? "Remove" : "Add"} ${item.title} ${isInWatchlist ? "from" : "to"} Watchlist`
						}
						accessibilityState={{
							disabled: isPending || isLoading,
							busy: isPending || isLoading,
						}}
						disabled={isPending || isLoading}
						onPress={
							isLoadError ? refetch : () => toggle("watchlist", isInWatchlist)
						}
						className="flex-row items-center justify-center gap-2 self-start rounded-lg border border-border px-3 py-3"
						style={{ opacity: isPending || isLoading ? 0.5 : 1 }}
					>
						{isInWatchlist ? (
							<Check size={16} color="#b88b00" />
						) : (
							<Bookmark size={16} color="#b88b00" />
						)}
						<Text className="font-semibold text-sm">
							{isLoadError
								? "Retry Watchlist"
								: isInWatchlist
									? "In Watchlist"
									: "Watchlist"}
						</Text>
					</Pressable>
				)}
			</View>
		</View>
	);
}

function CollectionSkeleton() {
	return (
		<View
			accessibilityLabel="Loading notification collection"
			className="gap-6"
		>
			<View className="h-4 w-40 rounded bg-background-subtle" />
			<View className="h-9 w-3/4 rounded bg-background-subtle" />
			{[0, 1, 2].map((key) => (
				<View key={key} className="flex-row gap-4">
					<View
						style={{ width: 96, height: 144 }}
						className="rounded-lg bg-background-subtle"
					/>
					<View className="flex-1 gap-3">
						<View className="h-6 w-3/4 rounded bg-background-subtle" />
						<View className="h-20 rounded bg-background-subtle" />
						<View className="h-10 w-28 rounded bg-background-subtle" />
					</View>
				</View>
			))}
		</View>
	);
}

function RecapSummary({ recap }: { recap: WatchRecapDto }) {
	return (
		<View accessibilityLabel="Watch recap" className="gap-6 pt-3">
			<View className="flex-row gap-6 border-border border-y py-6">
				{[
					["Movie Watches", recap.movieWatches],
					["Episode Watches", recap.episodeWatches],
				].map(([label, count]) => (
					<View key={label} className="flex-1 gap-2">
						<Text selectable className="font-display-bold text-5xl">
							{count}
						</Text>
						<Text className="text-muted-foreground text-sm">{label}</Text>
					</View>
				))}
			</View>
			{recap.firstWatch ? (
				<View className="gap-5">
					{(
						[
							["First Watch", recap.firstWatch],
							["Last Watch", recap.lastWatch],
						] as const
					).map(
						([label, watch]) =>
							watch && (
								<View key={label} className="gap-2">
									<Text className="text-muted-foreground text-sm">{label}</Text>
									<Link href={watch.path as Href}>
										<Text className="font-display-bold text-lg underline">
											{watch.title}
										</Text>
									</Link>
									<Text className="text-muted-foreground text-sm">
										{formatInstant(watch.watchedAt, "en-GB", {
											timeZone: recap.timezone,
											dateStyle: "medium",
											timeStyle: "short",
										})}{" "}
										· {recap.timezone}
									</Text>
								</View>
							),
					)}
				</View>
			) : (
				<View className="gap-3">
					<Text>
						No dated Watches this period. Add a Watch to your Shelf to start
						your next recap.
					</Text>
					<Link href="/search" className="text-foreground underline">
						Find something to watch
					</Link>
				</View>
			)}
		</View>
	);
}
