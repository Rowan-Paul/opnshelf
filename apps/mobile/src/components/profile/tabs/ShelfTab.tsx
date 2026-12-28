import {
	type EpisodeGrouping,
	episodeGrouping,
	episodeGroupingOptions,
	groupedEpisodeLabel,
	type ShelfEpisode,
	type ShelfResponseDto,
	shelfDayLabel,
	shelfEpisodeTime,
	shelfEpisodeTitle,
	shelfItemCount,
	shelfItemKey,
	useShelfEpisodes,
} from "@opnshelf/api";
import {
	deviceDateFormat,
	formatInstant,
	NUMERIC_DATE,
	nowMs,
} from "@opnshelf/api/time";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import {
	Check,
	ChevronDown,
	ChevronRight,
	Film,
	Layers,
	Search,
	SlidersHorizontal,
	Tv,
	X,
} from "lucide-react-native";
import { memo, type ReactNode, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { shelfItemToCardItem } from "@/components/home/ShelfPreviewRow";
import { MediaCard } from "@/components/media/MediaCard";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { canLoadMore, LoadMoreFooter } from "@/components/ui/load-more";
import { PosterGridSkeleton } from "@/components/ui/skeletons";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { showHref } from "@/lib/media-href";
import { groupShelfSections } from "@/lib/shelf-sections";
import { useDebounce } from "@/lib/use-debounce";
import { useEndReached } from "@/lib/use-end-reached";
import { useMediaCardColumns } from "@/lib/use-media-card-columns";
import { useInfiniteProfileShelf } from "@/lib/use-public-profile";
import { useWatchActions } from "@/lib/use-watch-actions";
import { useThemeColors } from "@/theme/colors";

type Filter = "all" | "movie" | "episode";
type SortOrder = "newest" | "oldest";

const FILTERS: { key: Filter; label: string; icon?: typeof Film }[] = [
	{ key: "all", label: "All" },
	{ key: "movie", label: "Movies", icon: Film },
	{ key: "episode", label: "TV", icon: Tv },
];

/**
 * Shelf tab: grid of the user's watched movies + episodes, loaded page by page
 * as the reader scrolls, with type filter pills and a search box. Mirrors the
 * web shelf page (which pages by URL instead). Rendered inside the parent
 * screen's `EndReachedScrollView`, so it does not own a list. `showHeading`
 * is off on the full-screen route, where the stack header already says "Shelf".
 */
export function ShelfTab({
	userDid,
	isOwner = false,
	initialFilter = "all",
	showHeading = true,
}: {
	userDid: string;
	isOwner?: boolean;
	initialFilter?: Filter;
	showHeading?: boolean;
}) {
	const colors = useThemeColors();
	const [filter, setFilter] = useState<Filter>(initialFilter);
	const [search, setSearch] = useState("");
	const [grouping, setGrouping] = useState<EpisodeGrouping>(() => {
		try {
			return episodeGrouping(SecureStore.getItem("shelf-grouping"));
		} catch {
			return "none";
		}
	});
	const [showDividers, setShowDividers] = useState(true);
	const [sort, setSort] = useState<SortOrder>("newest");
	const [viewSheetVisible, setViewSheetVisible] = useState(false);
	const debounced = useDebounce(search.trim(), 350);
	const columns = useMediaCardColumns();

	// Filters live in the query key, so changing one starts over from page 1.
	const {
		data,
		isLoading,
		isError,
		fetchNextPage,
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
	} = useInfiniteProfileShelf(userDid, {
		type: filter === "all" ? undefined : filter,
		search: debounced,
		...(grouping === "none" ? {} : { groupEpisodes: grouping }),
		sortOrder: sort === "oldest" ? "asc" : "desc",
	});

	// Typing in the search box re-renders this tab with every loaded Watch still
	// on screen, so the items, sections and cards keep their identity until the
	// data, the day or the device's date format changes.
	const dateFormat = deviceDateFormat();
	const today = formatInstant(nowMs(), undefined, NUMERIC_DATE);
	const items = useMemo(
		() => data?.pages.flatMap((page) => page.items) ?? [],
		[data],
	);
	const shelfToday = data?.pages[0]?.shelfToday;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the labels say "Today" and are written in the device's date format.
	const sections = useMemo(
		() => groupShelfSections(items, shelfDayLabel(shelfToday)),
		[items, shelfToday, today, dateFormat],
	);
	const loadMore = { hasNextPage, isFetchingNextPage, isFetchNextPageError };
	useEndReached(() => {
		if (canLoadMore(loadMore)) void fetchNextPage();
	});

	const changeFilter = (next: Filter) => setFilter(next);
	const changeSort = (next: SortOrder) => setSort(next);

	return (
		<View className="gap-4 px-4 pt-4 pb-12">
			{showHeading ? (
				<Text className="text-display-2 text-foreground">Shelf</Text>
			) : null}

			<TextField
				leading={<Search color={colors.mutedForeground} size={18} />}
				trailing={
					search.length > 0 ? (
						<Pressable hitSlop={8} onPress={() => setSearch("")}>
							<X color={colors.mutedForeground} size={18} />
						</Pressable>
					) : null
				}
				value={search}
				onChangeText={setSearch}
				placeholder="Search shelf…"
				autoCapitalize="none"
				autoCorrect={false}
			/>

			<View className="flex-row items-center justify-between gap-3">
				<View className="flex-1 flex-row flex-wrap gap-2">
					{FILTERS.map((f) => {
						const isActive = filter === f.key;
						const Icon = f.icon;
						return (
							<Pressable
								key={f.key}
								onPress={() => changeFilter(f.key)}
								className={cn(
									"flex-row items-center gap-1.5 rounded-full px-3 py-1.5",
									isActive ? "bg-primary" : "bg-background-subtle",
								)}
							>
								{Icon ? (
									<Icon
										color={
											isActive
												? colors.accentForeground
												: colors.mutedForeground
										}
										size={14}
									/>
								) : null}
								<Text
									className={cn(
										"font-medium text-sm",
										isActive
											? "text-primary-foreground"
											: "text-muted-foreground",
									)}
								>
									{f.label}
								</Text>
							</Pressable>
						);
					})}
				</View>

				<Pressable
					onPress={() => setViewSheetVisible(true)}
					accessibilityRole="button"
					accessibilityLabel="View options"
					className="flex-row items-center gap-1.5 rounded-full bg-background-subtle px-3 py-1.5"
				>
					<SlidersHorizontal color={colors.mutedForeground} size={14} />
					<Text className="font-medium text-muted-foreground text-sm">
						View
					</Text>
					<ChevronDown color={colors.mutedForeground} size={14} />
				</Pressable>
			</View>

			<ShelfViewSheet
				visible={viewSheetVisible}
				onDismiss={() => setViewSheetVisible(false)}
				grouping={grouping}
				onGroupingChange={(value) => {
					setGrouping(value);
					void SecureStore.setItemAsync("shelf-grouping", value).catch(
						() => undefined,
					);
				}}
				groupByDate={showDividers}
				onGroupByDateChange={setShowDividers}
				sort={sort}
				onSortChange={changeSort}
			/>

			{isLoading ? (
				<PosterGridSkeleton columns={columns} />
			) : isError && items.length === 0 ? (
				<ErrorState message="Couldn't load this shelf." />
			) : items.length === 0 ? (
				<EmptyState
					icon={Film}
					title={debounced ? "No results" : "Shelf is empty"}
					message={debounced ? `Nothing matched “${debounced}”.` : undefined}
				/>
			) : showDividers ? (
				<View className="gap-6">
					{sections.map((section) => (
						<ShelfDay
							key={JSON.stringify([
								userDid,
								section.items[0]?.dayKey ?? section.label,
							])}
							label={section.label}
							count={shelfItemCount(section.items)}
						>
							<View className="flex-row flex-wrap">
								{section.items.map((item) => (
									<ShelfWatchCard
										key={shelfItemKey(item, grouping)}
										item={item}
										isOwner={isOwner}
										userDid={userDid}
										grouping={grouping}
										columns={columns}
										dateFormat={dateFormat}
									/>
								))}
							</View>
						</ShelfDay>
					))}
				</View>
			) : (
				<View className="flex-row flex-wrap">
					{items.map((item) => (
						<ShelfWatchCard
							key={shelfItemKey(item, grouping)}
							item={item}
							isOwner={isOwner}
							userDid={userDid}
							grouping={grouping}
							columns={columns}
							dateFormat={dateFormat}
						/>
					))}
				</View>
			)}

			<LoadMoreFooter
				{...loadMore}
				onRetry={() => void fetchNextPage()}
				skeleton={<PosterGridSkeleton rows={1} columns={columns} />}
			/>
		</View>
	);
}

function ShelfDay({
	label,
	count,
	children,
}: {
	label: string;
	count: string;
	children: ReactNode;
}) {
	const [expanded, setExpanded] = useState(true);
	const Chevron = expanded ? ChevronDown : ChevronRight;
	const colors = useThemeColors();
	return (
		<View className="gap-3">
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded }}
				accessibilityLabel={`${label}, ${count}`}
				onPress={() => setExpanded((value) => !value)}
				className="min-h-11 flex-row items-center gap-3 border-border border-b py-2"
			>
				<Text className="flex-1 text-display-3 text-foreground">{label}</Text>
				<Text className="text-muted-foreground text-sm tabular-nums">
					{count}
				</Text>
				<Chevron size={18} color={colors.mutedForeground} />
			</Pressable>
			{expanded && children}
		</View>
	);
}

const ShelfWatchCard = memo(function ShelfWatchCard({
	userDid,
	grouping,
	item,
	isOwner,
	columns,
}: {
	item: ShelfResponseDto["items"][number];
	userDid: string;
	grouping: EpisodeGrouping;
	isOwner: boolean;
	columns: number;
	/** Not read here: a change re-renders the card, which prints a Watch date. */
	dateFormat: string;
}) {
	const isMovie = item.type === "movie";
	const actions = useWatchActions(
		isMovie
			? { mediaType: "movie", movieId: item.movieId }
			: { mediaType: "show", showId: item.showId },
	);

	const [open, setOpen] = useState(false);
	const grouped = !isMovie && item.groupedEpisodes;
	const watchId = item.id.replace(/^(movie|episode):/, "");
	const remove = () => {
		if (isMovie) actions.deleteMovieWatchHistoryEntry(watchId);
		else actions.deleteEpisodeWatchHistoryEntry(watchId);
	};

	return (
		<View className="px-1 pb-3" style={{ width: `${100 / columns}%` }}>
			<MediaCard
				item={
					grouped && !isMovie
						? {
								id: Number(item.showId),
								type: "show",
								title: item.showTitle,
								posterPath: item.posterPath,
								timestamp: shelfItemToCardItem(item).timestamp,
							}
						: shelfItemToCardItem(item)
				}
				isWatched
				watchCount={grouped ? undefined : item.watchCount}
				onRemove={isOwner && !grouped ? remove : undefined}
				// Each card mounts its own mutation, so removing several at once
				// spins only the cards actually being removed.
				isRemoving={
					isMovie
						? actions.isDeleteMovieEntryPending
						: actions.isDeleteEpisodeEntryPending
				}
			/>
			{grouped && !isMovie ? (
				<>
					<Pressable
						accessibilityRole="button"
						accessibilityLabel={`View ${groupedEpisodeLabel(grouped)} of ${item.showTitle}`}
						hitSlop={7}
						onPress={() => setOpen(true)}
						className="absolute top-1.5 left-2.5 h-7 flex-row items-center gap-1 rounded-full bg-black/70 px-2"
					>
						<Layers size={14} color="white" />
						<Text className="font-semibold text-sm text-white tabular-nums">
							{grouped}
						</Text>
					</Pressable>
					{open && (
						<EpisodeSheet
							item={item}
							userDid={userDid}
							grouping={grouping}
							close={() => setOpen(false)}
							remove={
								isOwner ? actions.deleteEpisodeWatchHistoryEntry : undefined
							}
							pending={actions.isDeleteEpisodeEntryPending}
						/>
					)}
				</>
			) : null}
		</View>
	);
});

const SORT_OPTIONS: { key: SortOrder; label: string }[] = [
	{ key: "newest", label: "Newest first" },
	{ key: "oldest", label: "Oldest first" },
];

/** Bottom sheet behind the "View" pill: date grouping + sort. Mirrors the web
 * shelf's View dropdown. */
function ShelfViewSheet({
	visible,
	onDismiss,
	grouping,
	onGroupingChange,
	groupByDate,
	onGroupByDateChange,
	sort,
	onSortChange,
}: {
	visible: boolean;
	onDismiss: () => void;
	grouping: EpisodeGrouping;
	onGroupingChange: (value: EpisodeGrouping) => void;
	groupByDate: boolean;
	onGroupByDateChange: (grouped: boolean) => void;
	sort: SortOrder;
	onSortChange: (sort: SortOrder) => void;
}) {
	const colors = useThemeColors();
	return (
		<BottomSheetModal visible={visible} onRequestClose={onDismiss}>
			<View className="flex-1 justify-end">
				<Pressable className="flex-1" onPress={onDismiss} />
				<View className="gap-3 rounded-t-2xl border border-border bg-card p-5">
					<View className="flex-row items-center justify-between">
						<Text className="font-display-bold text-foreground text-lg">
							View
						</Text>
						<Pressable hitSlop={8} onPress={onDismiss}>
							<X color={colors.mutedForeground} size={22} />
						</Pressable>
					</View>

					<Pressable
						onPress={() => onGroupByDateChange(!groupByDate)}
						accessibilityRole="switch"
						accessibilityState={{ checked: groupByDate }}
						className="flex-row items-center justify-between rounded-lg border border-border p-3"
					>
						<Text
							className={cn(
								"font-medium text-sm",
								groupByDate ? "text-foreground" : "text-muted-foreground",
							)}
						>
							Show date dividers
						</Text>
						{groupByDate ? (
							<Check color={colors.accent} size={18} strokeWidth={3} />
						) : null}
					</Pressable>

					<Text className="font-semibold text-muted-foreground text-xs uppercase">
						Group episodes
					</Text>
					<View className="flex-row gap-2">
						{episodeGroupingOptions.map(({ key, label }) => (
							<Pressable
								key={key}
								accessibilityRole="radio"
								accessibilityState={{ checked: key === grouping }}
								onPress={() => {
									onGroupingChange(key);
									onDismiss();
								}}
								className={cn(
									"flex-1 items-center rounded-lg border py-3",
									key === grouping
										? "border-primary bg-primary"
										: "border-border",
								)}
							>
								<Text
									className={cn(
										"font-medium text-sm",
										key === grouping
											? "text-primary-foreground"
											: "text-foreground",
									)}
								>
									{label}
								</Text>
							</Pressable>
						))}
					</View>
					<Text className="font-semibold text-muted-foreground text-xs uppercase">
						Sort
					</Text>
					<View className="gap-2">
						{SORT_OPTIONS.map((option) => {
							const isActive = sort === option.key;
							return (
								<Pressable
									key={option.key}
									onPress={() => {
										onSortChange(option.key);
										onDismiss();
									}}
									className="flex-row items-center justify-between rounded-lg border border-border p-3"
								>
									<Text
										className={cn(
											"font-medium text-sm",
											isActive ? "text-foreground" : "text-muted-foreground",
										)}
									>
										{option.label}
									</Text>
									{isActive ? (
										<Check color={colors.accent} size={18} strokeWidth={3} />
									) : null}
								</Pressable>
							);
						})}
					</View>
				</View>
			</View>
		</BottomSheetModal>
	);
}

function EpisodeSheet({
	item,
	userDid,
	grouping,
	close: onClosed,
	remove,
	pending,
}: {
	item: ShelfEpisode;
	userDid: string;
	grouping: EpisodeGrouping;
	close: () => void;
	remove?: (id: string) => void;
	pending: boolean;
}) {
	const [visible, setVisible] = useState(true);
	const [selected, setSelected] = useState<ShelfEpisode>();
	const close = () => setVisible(false);
	const list = useShelfEpisodes(userDid, item.id, grouping);
	const colors = useThemeColors();
	return (
		<BottomSheetModal
			visible={visible}
			onRequestClose={close}
			onClosed={() => {
				onClosed();
				if (selected)
					router.push(
						showHref(
							selected.showId,
							selected.showTitle,
							selected.seasonNumber,
							selected.episodeNumber,
						),
					);
			}}
		>
			<View className="flex-1 justify-end">
				<Pressable className="flex-1" onPress={close} />
				<View className="max-h-[80%] gap-3 rounded-t-2xl bg-card px-5 pt-5 pb-10">
					<View className="flex-row items-center gap-2">
						<Text className="flex-1 font-display-bold text-foreground text-lg">
							{item.showTitle} ·{" "}
							{groupedEpisodeLabel(item.groupedEpisodes ?? 0)}
						</Text>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel="Close"
							hitSlop={10}
							onPress={close}
						>
							<X size={22} color={colors.mutedForeground} />
						</Pressable>
					</View>
					<ScrollView>
						{list.loading && <Text>Loading episodes…</Text>}
						{list.episodes.map((entry) => (
							<View
								key={entry.id}
								className="flex-row items-center gap-3 border-border border-b py-3"
							>
								<Pressable
									accessibilityRole="link"
									className="flex-1"
									onPress={() => {
										setSelected(entry);
										close();
									}}
								>
									<Text className="font-medium text-foreground">
										{shelfEpisodeTitle(entry)}
									</Text>
									<Text className="text-muted-foreground text-xs">
										{shelfEpisodeTime(entry)}
									</Text>
								</Pressable>
								{remove && (
									<Pressable
										disabled={pending}
										accessibilityRole="button"
										accessibilityLabel={`Remove ${shelfEpisodeTitle(entry)} · ${shelfEpisodeTime(entry)}`}
										hitSlop={6}
										onPress={() =>
											Alert.alert(
												"Remove from Shelf?",
												shelfEpisodeTitle(entry) +
													" · " +
													shelfEpisodeTime(entry),
												[
													{ text: "Cancel", style: "cancel" },
													{
														text: "Remove",
														style: "destructive",
														onPress: () =>
															remove(entry.id.replace(/^episode:/, "")),
													},
												],
											)
										}
									>
										<Text className="text-destructive">Remove</Text>
									</Pressable>
								)}
							</View>
						))}
						{(list.more || list.error) && (
							<Pressable
								accessibilityRole="button"
								disabled={list.busy}
								onPress={list.load}
								className="py-4"
							>
								<Text className="text-center font-medium text-accent-text">
									{list.error ? "Retry" : list.more}
								</Text>
							</Pressable>
						)}
					</ScrollView>
				</View>
			</View>
		</BottomSheetModal>
	);
}
