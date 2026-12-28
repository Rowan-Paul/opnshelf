import {
	type ActivityDay,
	type ActivityGroup,
	groupActivitiesByDay,
	type SocialUserCardDto,
	socialControllerGetFeedInfiniteOptions,
	socialControllerSearchPeopleOptions,
	usersControllerGetMySettingsOptions,
} from "@opnshelf/api";
import { FlashList } from "@shopify/flash-list";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "expo-router";
import {
	type LucideIcon,
	MessageCircle,
	Search,
	UserPlus,
	Users,
	X,
} from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	NativeTabScreen,
	useNativeTabContentPadding,
} from "@/components/navigation/native-tab-screen";
import { ActivityCard } from "@/components/social/ActivityCard";
import { CircleFilterBar } from "@/components/social/CircleFilterBar";
import { UserRow } from "@/components/social/UserRow";
import {
	useFollowingWatchingActivity,
	WatchingActivity,
} from "@/components/social/WatchingActivity";
import { TourAnchor } from "@/components/tour/WelcomeTour";
import { Button } from "@/components/ui/button";
import {
	ActivityCardsSkeleton,
	UserRowsSkeleton,
} from "@/components/ui/skeletons";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useAuth } from "@/lib/auth-context";
import { posthog } from "@/lib/posthog";
import { useCircles } from "@/lib/use-circles";
import { useDebounce } from "@/lib/use-debounce";
import { useNow } from "@/lib/use-now";
import {
	useFollowing,
	useFollowToggle,
	useSuggestions,
} from "@/lib/use-social";
import { useThemeColors } from "@/theme/colors";

const PAGE_SIZE = 20;

/** Day headings are rows of their own so FlashList can stick them. */
type FeedRow = ActivityDay | ActivityGroup;
const isDayRow = (row: FeedRow): row is ActivityDay => "groups" in row;

/**
 * Social is the Activity Feed with supporting Find people and Circles routes.
 * Its tab stays mounted while those routes are open, preserving the selected
 * Circle and the feed's scroll position on return.
 */
export default function SocialScreen() {
	const themeColors = useThemeColors();
	const insets = useSafeAreaInsets();
	const paddingBottom = useNativeTabContentPadding();
	const { user } = useAuth();
	const { data: settings } = useQuery(usersControllerGetMySettingsOptions());
	const [refreshing, setRefreshing] = useState(false);
	const now = useNow();

	const { data: circles = [] } = useCircles();
	const following = useFollowing(user?.handle ?? "", 1);
	const [activeCircleId, setActiveCircleId] = useState<string | undefined>();
	const watching = useFollowingWatchingActivity({ circleId: activeCircleId });

	// If the selected circle was deleted elsewhere, fall back to the full feed.
	useEffect(() => {
		if (activeCircleId && !circles.some((c) => c.id === activeCircleId)) {
			setActiveCircleId(undefined);
		}
	}, [activeCircleId, circles]);

	const {
		data,
		isLoading,
		isError,
		hasNextPage,
		isFetchingNextPage,
		fetchNextPage,
		refetch,
	} = useInfiniteQuery({
		...socialControllerGetFeedInfiniteOptions({
			query: {
				groupEpisodes: "day",
				pageSize: PAGE_SIZE,
				circleId: activeCircleId,
			},
		}),
		initialPageParam: 1,
		getNextPageParam: (lastPage) =>
			lastPage.hasNextPage ? lastPage.page + 1 : undefined,
	});

	// Headings and card times must agree on the day, so they share one zone.
	const timezone = settings?.timezone ?? "UTC";
	const { rows, dayIndices } = useMemo(() => {
		const items = data?.pages.flatMap((page) => page.items) ?? [];
		const rows = groupActivitiesByDay(items, timezone, now).flatMap(
			(day): FeedRow[] => [day, ...day.groups],
		);
		return {
			rows,
			dayIndices: rows.flatMap((row, index) => (isDayRow(row) ? [index] : [])),
		};
	}, [data, timezone, now]);
	// Once per mount: page appends and refetches also change `data`.
	const activityViewed = useRef(false);
	useEffect(() => {
		if (data && !activityViewed.current) {
			activityViewed.current = true;
			posthog?.capture("activity_viewed", { surface: "social" });
		}
	}, [data]);

	const onRefresh = async () => {
		setRefreshing(true);
		try {
			await refetch();
		} finally {
			setRefreshing(false);
		}
	};

	const refreshControl = (
		<RefreshControl
			refreshing={refreshing}
			onRefresh={onRefresh}
			tintColor={themeColors.accent}
			colors={[themeColors.accent]}
		/>
	);

	return (
		<NativeTabScreen style={{ paddingTop: insets.top }}>
			<TourAnchor id="social" className="px-4 pt-3 pb-3">
				<Text className="text-display-2 text-foreground">Social</Text>
				<Text className="text-muted-foreground text-sm">
					Recent watches and reviews from people you follow
				</Text>
			</TourAnchor>
			<View className="flex-row gap-2 px-4 pb-3">
				<SocialLink href="/social/find" icon={Search} label="Find people" />
				<SocialLink href="/social/circles" icon={Users} label="Circles" />
			</View>

			{circles.length > 0 && !following.isLoading ? (
				<CircleFilterBar
					circles={circles}
					activeCircleId={activeCircleId}
					onSelect={setActiveCircleId}
				/>
			) : null}

			{following.isLoading || isLoading ? (
				<View className="px-4 pt-3">
					<ActivityCardsSkeleton rows={3} />
				</View>
			) : following.isError ? (
				<ErrorState
					message="Couldn't load the people you follow."
					onRetry={() => void following.refetch()}
				/>
			) : following.items.length === 0 ? (
				<NoFollowsContent />
			) : isError && rows.length === 0 ? (
				// Check-ins come from their own request, so they stay visible
				// above the feed's error instead of hiding it.
				<>
					<WatchingActivity items={watching} following />
					<ErrorState
						message="Couldn't load activity."
						onRetry={() => void refetch()}
					/>
				</>
			) : rows.length === 0 && watching.length === 0 ? (
				<EmptyFeed
					activeCircleId={activeCircleId}
					onShowAll={() => setActiveCircleId(undefined)}
				/>
			) : (
				<FlashList
					data={rows}
					stickyHeaderIndices={dayIndices}
					getItemType={(row) => (isDayRow(row) ? "day" : "activity")}
					ListHeaderComponent={<WatchingActivity items={watching} following />}
					keyExtractor={(row) => (isDayRow(row) ? row.day : row.id)}
					// Rows carry their own inset: a stuck heading renders outside the
					// content container and has to cover the full width.
					renderItem={({ item: row }) =>
						isDayRow(row) ? (
							<View className="bg-background px-4 py-2">
								<Text
									accessibilityRole="header"
									className="font-semibold text-muted-foreground text-sm"
								>
									{row.label}
								</Text>
							</View>
						) : (
							<View className="px-4 pb-4">
								<ActivityCard
									key={row.id}
									activity={row.items[0]}
									episodes={row.items}
									review={row.review}
									userTimezone={timezone}
									userTimeFormat={settings?.timeFormat}
								/>
							</View>
						)
					}
					contentContainerStyle={{ paddingBottom }}
					refreshControl={refreshControl}
					onEndReachedThreshold={0.5}
					onEndReached={() => {
						if (hasNextPage && !isFetchingNextPage) fetchNextPage();
					}}
					ListFooterComponent={
						isFetchingNextPage ? (
							<View className="px-4 py-3">
								<ActivityCardsSkeleton rows={1} />
							</View>
						) : null
					}
				/>
			)}
		</NativeTabScreen>
	);
}

function NoFollowsContent() {
	const themeColors = useThemeColors();
	const paddingBottom = useNativeTabContentPadding();
	const { user } = useAuth();
	const [query, setQuery] = useState("");
	const debouncedQuery = useDebounce(query.trim(), 350);
	const hasQuery = debouncedQuery.length > 0;
	const searchQuery = useQuery({
		...socialControllerSearchPeopleOptions({
			query: { q: debouncedQuery, pageSize: 20 },
		}),
		enabled: hasQuery,
	});
	const suggestionsQuery = useSuggestions(!hasQuery);
	const people = hasQuery
		? (searchQuery.data?.items ?? [])
		: (suggestionsQuery.data?.items ?? []);
	const isLoading = hasQuery
		? searchQuery.isLoading
		: suggestionsQuery.isLoading;
	const isError = hasQuery ? searchQuery.isError : suggestionsQuery.isError;
	const retry = hasQuery ? searchQuery.refetch : suggestionsQuery.refetch;

	return (
		<ScrollView
			keyboardShouldPersistTaps="handled"
			contentContainerClassName="gap-4 px-4 pt-2"
			contentContainerStyle={{ paddingBottom }}
		>
			<View className="gap-1">
				<Text className="font-display-semibold text-foreground text-lg">
					Find people to follow
				</Text>
				<Text className="text-muted-foreground text-sm">
					Follow people to fill your Activity Feed with their watches and
					reviews.
				</Text>
			</View>
			<TextField
				leading={<Search color={themeColors.mutedForeground} size={18} />}
				trailing={
					query.length > 0 ? (
						<Pressable hitSlop={8} onPress={() => setQuery("")}>
							<X color={themeColors.mutedForeground} size={18} />
						</Pressable>
					) : null
				}
				value={query}
				onChangeText={setQuery}
				placeholder="Search people"
				autoCapitalize="none"
				autoCorrect={false}
				returnKeyType="search"
			/>
			<Text className="text-display-3 text-foreground">
				{hasQuery ? "Search results" : "Suggested people"}
			</Text>
			{isLoading ? (
				<UserRowsSkeleton />
			) : isError && people.length === 0 ? (
				<ErrorState
					message="Couldn't find people."
					onRetry={() => void retry()}
				/>
			) : people.length > 0 ? (
				<View className="gap-2">
					{people.map((person) => (
						<ActivitySuggestion
							key={person.did}
							person={person}
							isSelf={person.did === user?.did}
						/>
					))}
				</View>
			) : (
				<Text className="text-muted-foreground text-sm">
					{hasQuery
						? `No users match “${debouncedQuery}”.`
						: "No suggestions right now."}
				</Text>
			)}
		</ScrollView>
	);
}

function SocialLink({
	href,
	icon: Icon,
	label,
}: {
	href: "/social/find" | "/social/circles";
	icon: LucideIcon;
	label: string;
}) {
	const themeColors = useThemeColors();
	return (
		<Link href={href} asChild>
			<Pressable className="flex-1 flex-row items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
				<Icon color={themeColors.mutedForeground} size={16} />
				<Text className="font-semibold text-foreground text-sm">{label}</Text>
			</Pressable>
		</Link>
	);
}

function ActivitySuggestion({
	person,
	isSelf,
}: {
	person: SocialUserCardDto;
	isSelf: boolean;
}) {
	const { toggle } = useFollowToggle();
	return <UserRow user={person} isSelf={isSelf} onToggleFollow={toggle} />;
}

function EmptyFeed({
	activeCircleId,
	onShowAll,
}: {
	activeCircleId?: string;
	onShowAll: () => void;
}) {
	const themeColors = useThemeColors();
	// Same copy and actions as the Web App's Activity Feed empty states.
	return (
		<View className="flex-1 items-center justify-center gap-2 px-8 py-20">
			<MessageCircle color={themeColors.mutedForeground} size={44} />
			<Text className="text-center font-display-semibold text-lg">
				{activeCircleId ? "No activity from this Circle" : "No activity yet"}
			</Text>
			<Text className="text-center text-muted-foreground text-sm">
				{activeCircleId
					? "Try another Circle or add people to this one."
					: "Follow people to see what they're watching."}
			</Text>
			{activeCircleId ? (
				<View className="mt-2 flex-row gap-2">
					<Link href={`/social/circles/${activeCircleId}` as const} asChild>
						<Button label="Manage Circle" variant="secondary" size="sm" />
					</Link>
					<Button label="Show all activity" size="sm" onPress={onShowAll} />
				</View>
			) : (
				<Link href="/social/find" asChild>
					<Button
						label="Find people to follow"
						size="sm"
						className="mt-2"
						leading={<UserPlus color="#3f2e00" size={16} />}
					/>
				</Link>
			)}
		</View>
	);
}
