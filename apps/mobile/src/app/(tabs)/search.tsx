import {
	discoverControllerBecauseYouWatchedOptions,
	discoverControllerFromFollowsOptions,
	discoverControllerPopularOnYourServicesOptions,
	discoverControllerTrendingOptions,
	featuredControllerSelectionQueryKey,
	moviesControllerDiscoverMoviesOptions,
	type PersonSearchResultDto,
	parseGenreDiscovery,
	peopleControllerSearchPeopleInfiniteOptions,
	searchControllerSearchAllInfiniteOptions,
	showsControllerDiscoverShowsOptions,
	socialControllerSearchPeopleInfiniteOptions,
	type TmdbMovieResultDto,
	type TmdbShowResultDto,
	type UnifiedSearchResultDto,
	usersControllerGetMySettingsOptions,
} from "@opnshelf/api";
import { useSearchAnalytics } from "@opnshelf/api/analytics-react";
import { FlashList } from "@shopify/flash-list";
import {
	hashKey,
	useInfiniteQuery,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Image } from "expo-image";
import { Link, useIsFocused, useLocalSearchParams } from "expo-router";
import {
	ChevronRight,
	Clapperboard,
	Search,
	SearchX,
	User,
	Users,
	X,
} from "lucide-react-native";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { GenreDiscover } from "@/components/discover/GenreDiscover";
import { FeaturedContent } from "@/components/featured/FeaturedContent";
import { MediaCard, type MediaCardItem } from "@/components/media/MediaCard";
import { PersonRow } from "@/components/media/PersonRow";
import {
	NativeTabScreen,
	useNativeTabContentPadding,
} from "@/components/navigation/native-tab-screen";
import { TourAnchor } from "@/components/tour/WelcomeTour";
import { canLoadMore, LoadMoreFooter } from "@/components/ui/load-more";
import { Screen } from "@/components/ui/screen";
import {
	DiscoverRowsSkeleton,
	PosterGridSkeleton,
	UserRowsSkeleton,
} from "@/components/ui/skeletons";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/cn";
import { personHref } from "@/lib/media-href";
import { posthog } from "@/lib/posthog";
import { profileUrl, yearFromDate } from "@/lib/tmdb";
import { useDebounce } from "@/lib/use-debounce";
import { useMediaCardColumns } from "@/lib/use-media-card-columns";
import { ShowProgressScope } from "@/lib/use-show-progress";
import { useTwStyle } from "@/lib/use-tw-style";
import { useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";

type Tab = "all" | "movies" | "shows" | "cast" | "people";

const TABS: { key: Tab; label: string }[] = [
	{ key: "all", label: "All" },
	{ key: "movies", label: "Movies" },
	{ key: "shows", label: "Shows" },
	{ key: "cast", label: "Cast & Crew" },
	{ key: "people", label: "People" },
];

/**
 * Row for a TMDB person (cast/crew) search result: headshot, name, department.
 * Tapping opens the person detail page (`/people/[id]/[name]`). Distinct from
 * `PersonRow`, which is for app users (social) and links to a profile.
 */
function CastCrewRow({ person }: { person: PersonSearchResultDto }) {
	const themeColors = useThemeColors();
	const url = profileUrl(person.profile_path);
	return (
		<Link href={personHref(person.id, person.name)} asChild>
			<Pressable className="flex-row items-center gap-3 rounded-lg border border-border bg-card p-3">
				<View className="size-11 items-center justify-center overflow-hidden rounded-full bg-background-subtle">
					{url ? (
						<Image
							source={{ uri: url }}
							style={{ width: 44, height: 44 }}
							contentFit="cover"
						/>
					) : (
						<User color={themeColors.mutedForeground} size={20} />
					)}
				</View>
				<View className="min-w-0 flex-1">
					<Text
						className="font-medium text-foreground text-sm"
						numberOfLines={1}
					>
						{person.name}
					</Text>
					{person.known_for_department ? (
						<Text className="text-muted-foreground text-xs" numberOfLines={1}>
							{person.known_for_department}
						</Text>
					) : null}
				</View>
				<ChevronRight color={themeColors.mutedForeground} size={18} />
			</Pressable>
		</Link>
	);
}

/** Every list endpoint speaks the shared contract: page on while `hasNextPage`. */
function nextPage(lastPage: { page: number; hasNextPage: boolean }) {
	return lastPage.hasNextPage ? lastPage.page + 1 : undefined;
}

/**
 * Flatten accumulated pages and drop repeats. The unified search merges two
 * TMDB result sets per page, so an item can straddle a page boundary.
 */
function uniqueBy<T>(items: T[], keyOf: (item: T) => string): T[] {
	const seen = new Set<string>();
	return items.filter((item) => {
		const key = keyOf(item);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

function toMediaCardItem(r: UnifiedSearchResultDto): MediaCardItem {
	const isMovie = r.media_type === "movie";
	return {
		id: r.id,
		type: isMovie ? "movie" : "show",
		title: r.title || r.name || "Untitled",
		posterPath: r.poster_path,
		year: yearFromDate(isMovie ? r.release_date : r.first_air_date),
		rating: r.vote_average,
	};
}

/** TMDB discover rows: movies carry title/release_date, shows name/first_air_date. */
function toDiscoverCardItem(
	r: TmdbMovieResultDto | TmdbShowResultDto,
	type: "movie" | "show",
): MediaCardItem {
	const movie = type === "movie" ? (r as TmdbMovieResultDto) : null;
	const show = type === "show" ? (r as TmdbShowResultDto) : null;
	return {
		id: r.id,
		type,
		title: movie?.title || show?.name || "Untitled",
		posterPath: r.poster_path,
		year: yearFromDate(movie?.release_date || show?.first_air_date),
		rating: r.vote_average,
	};
}

/**
 * Horizontal rail mirroring SimilarMedia's SimilarRail. Renders nothing when
 * empty. Memoised: the screen re-renders each time its tab gains or loses focus.
 */
const DiscoverRail = memo(function DiscoverRail({
	title,
	items,
	anchorFirstCard,
}: {
	title: string;
	items: MediaCardItem[];
	/** Marks the first poster as the Welcome Tour's long-press target. */
	anchorFirstCard?: boolean;
}) {
	const wide = useWideLayout();
	const cardWidth = wide ? 148 : 124;
	if (items.length === 0) return null;
	return (
		<View className="pt-1 pb-3">
			<Text className="mb-2 px-4 text-display-3 text-foreground">{title}</Text>
			{/* Horizontal ScrollView, not FlatList: these rails live inside a
			    vertical ScrollView, and nested VirtualizedLists mis-measure their
			    height (later rails get clipped). Rails are short, so no
			    virtualization needed. items-start: horizontal ScrollView content
			    defaults to cross-axis stretch, which collapses aspect-ratio cards
			    (see CircleFilterBar). */}
			<ScrollView
				horizontal
				showsHorizontalScrollIndicator={false}
				contentContainerClassName="items-start gap-4 px-4"
			>
				{items.map((item, cardIndex) => {
					const key = `${item.type}-${item.id}`;
					return anchorFirstCard && cardIndex === 0 ? (
						<TourAnchor key={key} id="media-card" style={{ width: cardWidth }}>
							<MediaCard item={item} actions />
						</TourAnchor>
					) : (
						<View key={key} style={{ width: cardWidth }}>
							<MediaCard item={item} actions />
						</View>
					);
				})}
			</ScrollView>
		</View>
	);
});

/** Default landing state of the search tab when the query is empty. */
function DiscoverSections({
	isAuthenticated,
	isFocused,
}: {
	isAuthenticated: boolean;
	isFocused: boolean;
}) {
	const paddingBottom = useNativeTabContentPadding();
	const { user, isLoading: authLoading } = useAuth();
	const queryClient = useQueryClient();
	const { data: serviceSettings, isLoading: settingsLoading } = useQuery({
		...usersControllerGetMySettingsOptions(),
		enabled: isAuthenticated,
	});
	const hasServices =
		isAuthenticated && (serviceSettings?.streamingServiceIds.length ?? 0) > 0;
	const popularOnYourServices = useQuery({
		...discoverControllerPopularOnYourServicesOptions(),
		queryKeyHashFn: (key) =>
			hashKey([
				...key,
				user?.did,
				serviceSettings?.watchCountry,
				serviceSettings?.streamingServiceIds,
			]),
		enabled: hasServices && isFocused,
	});
	const fromFollows = useQuery({
		...discoverControllerFromFollowsOptions(),
		enabled: isAuthenticated && isFocused,
	});
	const becauseYouWatched = useQuery({
		...discoverControllerBecauseYouWatchedOptions(),
		enabled: isAuthenticated && isFocused,
	});
	const trending = useQuery({
		...discoverControllerTrendingOptions(),
		enabled: isFocused,
	});
	// Public TMDB rails, so guests and brand-new accounts get more than the one
	// trending row (issue #206).
	const popularMovies = useQuery({
		...moviesControllerDiscoverMoviesOptions(),
		enabled: isFocused,
	});
	const popularShows = useQuery({
		...showsControllerDiscoverShowsOptions(),
		enabled: isFocused,
	});

	const discoverPending =
		authLoading ||
		settingsLoading ||
		popularOnYourServices.isLoading ||
		fromFollows.isLoading ||
		becauseYouWatched.isLoading ||
		trending.isLoading ||
		popularMovies.isLoading ||
		popularShows.isLoading;
	const [discoverReady, setDiscoverReady] = useState(false);
	useEffect(() => {
		if (isFocused && !discoverPending) setDiscoverReady(true);
	}, [isFocused, discoverPending]);

	const followsData = fromFollows.data;
	const becauseData = becauseYouWatched.data;
	const servicesData = hasServices ? popularOnYourServices.data : undefined;
	const trendingData = trending.data;
	const moviesData = popularMovies.data;
	const showsData = popularShows.data;
	// Built once per answer, so a rail keeps its items, and skips its render,
	// when only the tab's focus changed.
	const rails = useMemo(() => {
		const rows = becauseData?.rows ?? [];
		// Popular overlaps trending heavily (half the movie rail, measured), so the
		// popular rails only show what the rails above them didn't.
		const shownKeys = new Set(
			[
				...(followsData?.items ?? []),
				...(trendingData?.items ?? []),
				...rows.flatMap((r) => r.items),
			].map((r) => `${r.media_type}-${r.id}`),
		);
		const recommendationRows = rows.map((row) => ({
			key: `${row.seedMediaType}-${row.seedId}`,
			title: `Because you watched ${row.seedTitle}`,
			items: row.items.map(toMediaCardItem),
		}));
		return [
			{
				key: "follows",
				title: "From your follows",
				items: (followsData?.items ?? []).map(toMediaCardItem),
			},
			...recommendationRows.slice(0, 1),
			...(servicesData?.rows ?? []).map((row) => ({
				key: `service-${row.serviceId}`,
				title: `Popular on ${row.serviceName}`,
				items: row.items.map(toMediaCardItem),
			})),
			{
				key: "trending",
				title: "Trending this week",
				items: (trendingData?.items ?? []).map(toMediaCardItem),
			},
			...recommendationRows.slice(1),
			{
				key: "movies",
				title: "Popular movies",
				items: (moviesData?.items ?? [])
					.filter((r) => !shownKeys.has(`movie-${r.id}`))
					.map((r) => toDiscoverCardItem(r, "movie")),
			},
			{
				key: "shows",
				title: "Popular shows",
				items: (showsData?.items ?? [])
					.filter((r) => !shownKeys.has(`tv-${r.id}`))
					.map((r) => toDiscoverCardItem(r, "show")),
			},
		];
	}, [
		followsData,
		becauseData,
		servicesData,
		trendingData,
		moviesData,
		showsData,
	]);
	// The Welcome Tour's long-press step points at the first poster that
	// actually rendered, whichever rail that turns out to be.
	const firstFilledRail = rails.find((rail) => rail.items.length > 0)?.key;
	const showIds = rails.flatMap((rail) =>
		rail.items.filter((item) => item.type === "show").map((item) => item.id),
	);

	const [refreshing, setRefreshing] = useState(false);
	const onRefresh = async () => {
		setRefreshing(true);
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: featuredControllerSelectionQueryKey(),
			}),
			hasServices ? popularOnYourServices.refetch() : null,
			trending.refetch(),
			popularMovies.refetch(),
			popularShows.refetch(),
			isAuthenticated ? fromFollows.refetch() : null,
			isAuthenticated ? becauseYouWatched.refetch() : null,
		]);
		setRefreshing(false);
	};

	return (
		<ShowProgressScope showIds={showIds}>
			<ScrollView
				contentContainerStyle={{ paddingBottom }}
				showsVerticalScrollIndicator={false}
				keyboardShouldPersistTaps="handled"
				refreshControl={
					<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
				}
			>
				<FeaturedContent isFocused={isFocused} />
				{!discoverReady && discoverPending ? (
					<DiscoverRowsSkeleton />
				) : (
					rails.map((rail) => (
						<DiscoverRail
							key={rail.key}
							title={rail.title}
							items={rail.items}
							anchorFirstCard={rail.key === firstFilledRail}
						/>
					))
				)}
			</ScrollView>
		</ShowProgressScope>
	);
}

export default function SearchScreen() {
	const params = useLocalSearchParams();
	const filter =
		params.shortcutRequest && typeof params.q === "string"
			? null
			: parseGenreDiscovery(params);
	return filter ? (
		<GenreDiscover filter={filter} />
	) : (
		<KeywordSearchScreen
			key={
				typeof params.shortcutRequest === "string"
					? params.shortcutRequest
					: "search"
			}
		/>
	);
}

function KeywordSearchScreen() {
	const themeColors = useThemeColors();
	const paddingBottom = useNativeTabContentPadding();
	const { isAuthenticated } = useAuth();
	const isFocused = useIsFocused();
	const { q } = useLocalSearchParams<{
		q?: string;
		shortcutRequest?: string;
	}>();
	const [query, setQuery] = useState(typeof q === "string" ? q : "");
	const [activeTab, setActiveTab] = useState<Tab>("all");
	useEffect(() => {
		setQuery(typeof q === "string" ? q : "");
		setActiveTab("all");
	}, [q]);
	const debouncedQuery = useDebounce(query.trim(), 350);
	const hasQuery = debouncedQuery.length > 0;

	const peopleListStyle = useTwStyle("px-4 pb-8");
	const gridListStyle = useTwStyle("px-3 pb-8");
	const numColumns = useMediaCardColumns();

	// Every results list loads its next page as the reader nears the bottom.
	const mediaQuery = useInfiniteQuery({
		...searchControllerSearchAllInfiniteOptions({
			query: { query: debouncedQuery },
		}),
		initialPageParam: 1,
		getNextPageParam: nextPage,
		enabled:
			isFocused && hasQuery && activeTab !== "people" && activeTab !== "cast",
	});

	const peopleQuery = useInfiniteQuery({
		...socialControllerSearchPeopleInfiniteOptions({
			query: { q: debouncedQuery, pageSize: 20 },
		}),
		initialPageParam: 1,
		getNextPageParam: nextPage,
		enabled: isFocused && hasQuery && activeTab === "people",
	});

	// Cast & Crew (TMDB people) — public, only fetched on its own tab.
	const castQuery = useInfiniteQuery({
		...peopleControllerSearchPeopleInfiniteOptions({
			query: { query: debouncedQuery },
		}),
		initialPageParam: 1,
		getNextPageParam: nextPage,
		enabled: isFocused && hasQuery && activeTab === "cast",
	});

	const results = useMemo(
		() =>
			uniqueBy(
				mediaQuery.data?.pages.flatMap((page) => page.items) ?? [],
				(r) => `${r.media_type}-${r.id}`,
			),
		[mediaQuery.data],
	);
	const movies = useMemo(
		() => results.filter((r) => r.media_type === "movie").map(toMediaCardItem),
		[results],
	);
	const shows = useMemo(
		() => results.filter((r) => r.media_type === "tv").map(toMediaCardItem),
		[results],
	);
	const allMedia = useMemo(() => results.map(toMediaCardItem), [results]);
	const people = peopleQuery.data?.pages.flatMap((page) => page.items) ?? [];
	const cast = useMemo(
		() =>
			uniqueBy(castQuery.data?.pages.flatMap((page) => page.items) ?? [], (p) =>
				String(p.id),
			),
		[castQuery.data],
	);
	const trackedQuery =
		activeTab === "people"
			? peopleQuery
			: activeTab === "cast"
				? castQuery
				: mediaQuery;
	useSearchAnalytics({
		query: debouncedQuery,
		tab: activeTab,
		surface: "search",
		enabled: isFocused,
		ready:
			trackedQuery.isSuccess &&
			!trackedQuery.isFetching &&
			!trackedQuery.isPlaceholderData,
		resultCount: trackedQuery.data?.pages[0]?.items.length ?? 0,
		capture: (event, properties) => posthog?.capture(event, properties),
	});

	const isPeople = activeTab === "people";
	const isCast = activeTab === "cast";
	const activeQuery = isPeople ? peopleQuery : isCast ? castQuery : mediaQuery;
	const gridData =
		activeTab === "movies" ? movies : activeTab === "shows" ? shows : allMedia;
	const loadMore = () => {
		if (canLoadMore(activeQuery)) void activeQuery.fetchNextPage();
	};
	const footer = (skeleton: ReactNode) => (
		<LoadMoreFooter
			isFetchingNextPage={activeQuery.isFetchingNextPage}
			isFetchNextPageError={activeQuery.isFetchNextPageError}
			onRetry={() => void activeQuery.fetchNextPage()}
			skeleton={skeleton}
		/>
	);

	const refreshControl = (
		<RefreshControl
			refreshing={activeQuery.isRefetching}
			onRefresh={() => {
				void activeQuery.refetch();
			}}
			tintColor={themeColors.accent}
			colors={[themeColors.accent]}
		/>
	);

	function renderBody() {
		if (!hasQuery) {
			return (
				<DiscoverSections
					isAuthenticated={isAuthenticated}
					isFocused={isFocused}
				/>
			);
		}
		if (activeQuery.isLoading) {
			return (
				<View className="px-3 pt-3">
					<PosterGridSkeleton columns={numColumns} />
				</View>
			);
		}
		// Only an initial failure gets the full-page error. A failed later page
		// keeps the loaded results and shows the footer's Retry instead.
		if (activeQuery.isError && !activeQuery.data) {
			return <ErrorState message="Couldn't load search results. Try again." />;
		}

		if (isPeople) {
			if (people.length === 0) {
				return (
					<EmptyState
						icon={Users}
						title="No people found"
						message={`No users match “${debouncedQuery}”.`}
					/>
				);
			}
			return (
				<FlashList
					data={people}
					keyExtractor={(p) => p.did}
					renderItem={({ item }) => (
						<View className="pb-2">
							<PersonRow person={item} />
						</View>
					)}
					contentContainerStyle={{ ...peopleListStyle, paddingBottom }}
					keyboardShouldPersistTaps="handled"
					refreshControl={refreshControl}
					onEndReachedThreshold={0.5}
					onEndReached={loadMore}
					ListFooterComponent={footer(<UserRowsSkeleton rows={2} />)}
				/>
			);
		}

		if (isCast) {
			if (cast.length === 0) {
				return (
					<EmptyState
						icon={Clapperboard}
						title="No cast or crew found"
						message={`Nobody matched “${debouncedQuery}”.`}
					/>
				);
			}
			return (
				<FlashList
					data={cast}
					keyExtractor={(p) => String(p.id)}
					renderItem={({ item }) => (
						<View className="pb-2">
							<CastCrewRow person={item} />
						</View>
					)}
					contentContainerStyle={{ ...peopleListStyle, paddingBottom }}
					keyboardShouldPersistTaps="handled"
					refreshControl={refreshControl}
					onEndReachedThreshold={0.5}
					onEndReached={loadMore}
					ListFooterComponent={footer(<UserRowsSkeleton rows={2} />)}
				/>
			);
		}

		if (gridData.length === 0) {
			return (
				<EmptyState
					icon={SearchX}
					title="No results"
					message={`Nothing matched “${debouncedQuery}”.`}
				/>
			);
		}

		return (
			<ShowProgressScope
				showIds={gridData
					.filter((item) => item.type === "show")
					.map((item) => item.id)}
			>
				<FlashList
					key={`grid-${numColumns}`}
					data={gridData}
					numColumns={numColumns}
					keyExtractor={(item) => `${item.type}-${item.id}`}
					renderItem={({ item }) => (
						<View className="flex-1 px-1 pb-3">
							<MediaCard item={item} actions />
						</View>
					)}
					contentContainerStyle={{ ...gridListStyle, paddingBottom }}
					keyboardShouldPersistTaps="handled"
					refreshControl={refreshControl}
					onEndReachedThreshold={0.5}
					onEndReached={loadMore}
					ListFooterComponent={footer(
						<PosterGridSkeleton rows={1} columns={numColumns} />,
					)}
				/>
			</ShowProgressScope>
		);
	}

	return (
		<NativeTabScreen>
			<Screen className="px-0">
				<TourAnchor id="discover" className="px-4 pt-3 pb-3">
					<Text className="mb-3 text-display-2 text-foreground">Discover</Text>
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
						placeholder="Movies, shows, people…"
						autoCapitalize="none"
						autoCorrect={false}
						returnKeyType="search"
					/>

					{/* ponytail: pills only filter search results, so they stay hidden
				    on the discover state instead of filtering the rails too. */}
					{query.length > 0 ? (
						<View className="mt-3 flex-row gap-2">
							{TABS.map((tab) => {
								const isActive = activeTab === tab.key;
								return (
									<Pressable
										key={tab.key}
										onPress={() => setActiveTab(tab.key)}
										className={cn(
											"rounded-full px-3 py-1.5",
											isActive ? "bg-primary" : "bg-background-subtle",
										)}
									>
										<Text
											className={cn(
												"font-medium text-sm",
												isActive
													? "text-primary-foreground"
													: "text-muted-foreground",
											)}
										>
											{tab.label}
										</Text>
									</Pressable>
								);
							})}
						</View>
					) : null}
				</TourAnchor>

				<View className="flex-1">{renderBody()}</View>
			</Screen>
		</NativeTabScreen>
	);
}
