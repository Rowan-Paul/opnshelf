import {
	isListItemNoteTooLong,
	isListOrderChanged,
	type MediaInListDto,
	privacyControllerStatusOptions,
} from "@opnshelf/api";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import {
	Stack,
	useFocusEffect,
	useLocalSearchParams,
	usePreventRemove,
	useRouter,
} from "expo-router";
import {
	List as ListIcon,
	ListOrdered,
	Pencil,
	Plus,
	Share2,
	Trash2,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	RefreshControl,
	Share,
	View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { HeaderBackButton } from "@/components/AppHeader";
import { AddItemsToListSheet } from "@/components/lists/AddItemsToListSheet";
import { ListEditorSheet } from "@/components/lists/ListEditorSheet";
import { ListInfoCard } from "@/components/lists/ListInfoCard";
import { getItemLabel, ListItemCard } from "@/components/lists/ListItemCard";
import {
	LIST_EMPTY_OWNER_MESSAGE,
	LIST_EMPTY_TITLE,
	LIST_NO_MATCHES_MESSAGE,
	LIST_NO_MATCHES_TITLE,
	ListItemsToolbar,
	useListItemsFilter,
	useListSearch,
} from "@/components/lists/ListItemsToolbar";
import { ListSortSheet } from "@/components/lists/ListSortSheet";
import { ReorderableItemGrid } from "@/components/lists/ReorderableItemGrid";

import { Button } from "@/components/ui/button";
import { useDialog } from "@/components/ui/dialog";
import { KeyboardSheetModal } from "@/components/ui/keyboard-sheet-modal";
import { PosterGridSkeleton } from "@/components/ui/skeletons";
import {
	EmptyState,
	ErrorState,
	StaleDataNotice,
} from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/cn";
import { listItemToMediaCardItem } from "@/lib/list-media";

import { posthog } from "@/lib/posthog";
import {
	type ListSort,
	useDeleteList,
	useList,
	useRemoveListItem,
	useReorderListItems,
	useUpdateList,
	useUpdateListItemNote,
} from "@/lib/use-lists";
import { useMediaCardColumns } from "@/lib/use-media-card-columns";
import { useRefreshActiveQueries } from "@/lib/use-refresh";
import { ShowProgressScope } from "@/lib/use-show-progress";
import { useTwStyle } from "@/lib/use-tw-style";
import { webListUrl } from "@/lib/web-url";
import { useThemeColors } from "@/theme/colors";

/** `${mediaType}:${mediaId}` key, collapsing season/episode entries onto the show. */
const itemKey = (item: MediaInListDto) =>
	`${item.mediaType === "movie" ? "movie" : "show"}:${item.mediaId}`;

const idsOf = (items: MediaInListDto[]) => items.map((item) => item.id).join();

/** The signed-in user's own List: reorder, add, edit and delete. */
export function OwnListScreen() {
	const themeColors = useThemeColors();
	const { showDialog } = useDialog();
	const { slug, addInput, shortcutRequest } = useLocalSearchParams<{
		slug: string;
		addInput?: string;
		shortcutRequest?: string;
	}>();
	const router = useRouter();
	const gridStyle = useTwStyle("px-3 pt-3 pb-12");
	// Matches the read-only grid: the cells carry their own px-1 on top.
	const reorderStyle = useTwStyle("px-3 pt-3 pb-12");
	const numColumns = useMediaCardColumns();
	const { user, isAuthenticated } = useAuth();
	const toast = useToast();
	const { refreshing, onRefresh } = useRefreshActiveQueries();

	const [sort, setSort] = useState<ListSort>("position");
	const { search, setSearch, query } = useListSearch();
	const [preparingReorder, setPreparingReorder] = useState(false);

	const {
		list,
		items,
		isLoading,
		isError,
		isNotFound,
		refetch,
		isFetching,
		isFetchingNextPage,
		allLoaded,
		isLoadingAll,
		loadNextPage,
		whole,
	} = useList(slug, sort, !!query);
	const updateList = useUpdateList();
	const deleteList = useDeleteList();
	const noteMutation = useUpdateListItemNote();
	const [noteEditor, setNoteEditor] = useState<{
		item: MediaInListDto;
		text: string;
	} | null>(null);
	const { data: privacyStatus } = useQuery({
		...privacyControllerStatusOptions(),
		enabled: noteEditor !== null && !!list?.rkey,
	});
	const noteScope = privacyStatus?.scopes?.find(
		(scope) => scope.category === "lists" && scope.listRkey === list?.rkey,
	);
	const noteVisibility = noteScope?.migration
		? undefined
		: noteScope?.visibility;
	const noteTooLong =
		noteEditor !== null && isListItemNoteTooLong(noteEditor.text);
	const [noteAction, setNoteAction] = useState<"save" | "remove">("save");
	const removingNote = noteMutation.isPending && noteAction === "remove";
	const noteSheetStyle = useTwStyle("flex-1 justify-end");
	const closeNoteEditor = () => {
		if (!noteMutation.isPending) setNoteEditor(null);
	};
	const removeItem = useRemoveListItem(slug);
	const reorder = useReorderListItems(slug);

	const [editorVisible, setEditorVisible] = useState(false);
	const [addVisible, setAddVisible] = useState(false);
	useFocusEffect(useCallback(() => () => setAddVisible(false), []));
	useEffect(() => {
		if (slug === "watchlist" && shortcutRequest)
			setAddVisible(Boolean(addInput));
	}, [slug, addInput, shortcutRequest]);
	const [sortVisible, setSortVisible] = useState(false);
	const { filter, setFilter, filteredItems, isFiltered } = useListItemsFilter(
		items,
		query,
	);

	// Reorder mode holds its own working copy of the ordered items; committing
	// PUTs the full id list. The copy only ever comes from one full response,
	// and `draftSource` remembers it, so Done can tell whether the List changed.
	const [reorderMode, setReorderMode] = useState(false);
	const [orderedItems, setOrderedItems] = useState<MediaInListDto[]>([]);
	const [draftSource, setDraftSource] = useState("");
	// From Done until its check and save are over. The ref also stops a second
	// tap or a move that arrives before the next render.
	const [savingOrder, setSavingOrder] = useState(false);
	const savingRef = useRef(false);
	const setSaving = (saving: boolean) => {
		savingRef.current = saving;
		setSavingOrder(saving);
	};
	// Header back is ours; this is the swipe and Android's back button.
	usePreventRemove(savingOrder, () =>
		toast.show("Your new order is still being saved."),
	);

	const existingKeys = useMemo(() => new Set(items.map(itemKey)), [items]);

	const startDraft = useCallback((items: MediaInListDto[]) => {
		setOrderedItems(items);
		setDraftSource(idsOf(items));
	}, []);

	// Enter reorder mode when the read that `startReorder` asked for is in.
	useEffect(() => {
		if (!preparingReorder || whole.isFetching) return;
		setPreparingReorder(false);
		if (whole.isError || !whole.items) {
			toast.error("Couldn't load the whole list. Please try again.");
			return;
		}
		startDraft(whole.items);
		setReorderMode(true);
	}, [
		preparingReorder,
		whole.isFetching,
		whole.isError,
		whole.items,
		startDraft,
		toast,
	]);

	const handleRemove = (item: MediaInListDto) => {
		removeItem.mutate({
			path: { slug, mediaType: item.mediaType, mediaId: item.mediaId },
			query: {
				seasonNumber: item.seasonNumber,
				episodeNumber: item.episodeNumber,
			},
		});
	};

	const confirmDelete = () => {
		showDialog({
			title: "Delete list",
			description: `Delete “${list?.name ?? "this list"}”?`,
			actions: [
				{ label: "Cancel" },
				{
					label: "Delete",
					variant: "destructive",
					onPress: () =>
						deleteList.mutate(
							{ path: { slug } },
							{ onSuccess: () => router.back() },
						),
				},
			],
		});
	};

	const handleSaveEdit = (input: { name: string; description?: string }) => {
		updateList.mutate({ path: { slug }, body: input });
		setEditorVisible(false);
	};

	const handleShare = () => {
		if (!list || !user?.handle) return;
		Share.share({
			message: webListUrl(user.handle, list.slug),
			title: list.name,
		})
			.then((result) => {
				if (result.action === Share.sharedAction) {
					posthog?.capture("share_completed", { surface: "list_detail" });
				}
			})
			.catch(() => {});
	};

	const startReorder = () => {
		if (sort !== "position") {
			toast.show("Switch to Order sort to reorder", "error");
			return;
		}
		setPreparingReorder(true);
		void whole.refetch();
	};

	const moveItem = (from: number, to: number) => {
		// Done saves the order it was pressed on, so a later move would be lost.
		if (savingRef.current) return;
		setOrderedItems((current) => {
			if (to < 0 || to >= current.length) return current;
			const next = [...current];
			const [moved] = next.splice(from, 1);
			next.splice(to, 0, moved);
			return next;
		});
	};

	const commitReorder = async () => {
		if (savingRef.current) return;
		if (whole.isFetching || removeItem.isPending) {
			toast.error("This list is still updating. Try again in a moment.");
			return;
		}
		// Ask the server: nothing else reports a change made on another device.
		// The server refuses the save if one lands between this read and ours.
		setSaving(true);
		const latest = await whole.refetch();
		const current = latest && idsOf(latest.items);
		// Already the new order: an earlier save landed but its answer got lost.
		const saved = current === idsOf(orderedItems);
		if (!latest || (current !== draftSource && !saved)) {
			restartReorder(latest?.items);
		} else {
			try {
				await reorder.mutateAsync({
					path: { slug },
					body: {
						ids: orderedItems.map((item) => item.id),
						orderVersion: latest.orderVersion,
					},
				});
				setReorderMode(false);
			} catch (error) {
				if (isListOrderChanged(error))
					restartReorder((await whole.refetch())?.items);
			}
		}
		setSaving(false);
	};

	/** Nothing was saved: go on from the latest order, or keep the draft. */
	const restartReorder = (latest: MediaInListDto[] | undefined) => {
		if (latest) startDraft(latest);
		toast.error(
			latest
				? "This list changed, so your new order wasn't saved. Here's the latest."
				: "Couldn't check this list for changes, so your new order wasn't saved. Please try again.",
		);
	};

	// Back out of reorder mode; only bother confirming when the order changed.
	const cancelReorder = () => {
		if (savingOrder) return;
		const dirty = idsOf(orderedItems) !== draftSource;
		if (!dirty) {
			setReorderMode(false);
			return;
		}
		showDialog({
			title: "Discard changes?",
			description: "Your new order won't be saved.",
			actions: [
				{ label: "Keep editing" },
				{
					label: "Discard",
					variant: "destructive",
					onPress: () => setReorderMode(false),
				},
			],
		});
	};

	const canManage = list && !list.isDefault;
	const total = list?.total ?? 0;
	const showProgress = isAuthenticated && total > 0;

	return (
		<View className="flex-1 bg-background">
			<Stack.Screen
				options={{
					headerShown: true,
					title: reorderMode ? "Reorder" : (list?.name ?? "List"),
					headerRight:
						list && !reorderMode
							? () => (
									<View className="flex-row items-center gap-4">
										<Pressable hitSlop={8} onPress={handleShare}>
											<Share2 color={themeColors.mutedForeground} size={20} />
										</Pressable>
										<Pressable hitSlop={8} onPress={() => setAddVisible(true)}>
											<Plus color={themeColors.mutedForeground} size={22} />
										</Pressable>
										{canManage ? (
											<Pressable
												hitSlop={8}
												onPress={() => setEditorVisible(true)}
											>
												<Pencil color={themeColors.mutedForeground} size={20} />
											</Pressable>
										) : null}
										{canManage ? (
											<Pressable hitSlop={8} onPress={confirmDelete}>
												<Trash2 color={themeColors.destructive} size={20} />
											</Pressable>
										) : null}
									</View>
								)
							: reorderMode
								? () => (
										<Pressable
											hitSlop={8}
											onPress={commitReorder}
											disabled={savingOrder}
										>
											{savingOrder ? (
												<ActivityIndicator color={themeColors.accent} />
											) : (
												<Text className="font-semibold text-accent-text text-base">
													Done
												</Text>
											)}
										</Pressable>
									)
								: undefined,
					headerLeft: reorderMode
						? () => <HeaderBackButton onPress={cancelReorder} />
						: undefined,
				}}
			/>

			{/* React Query keeps the last data when a refetch fails, so the list
			    below is still worth showing. Replacing it with a full error state
			    threw away items the reader could still act on. */}
			{isError && list ? (
				<StaleDataNotice
					isRetrying={isFetching}
					message="Couldn't refresh this list. Showing what loaded last."
					onRetry={() => refetch()}
				/>
			) : null}

			{isLoading ? (
				<View className="px-3 pt-3">
					<PosterGridSkeleton columns={numColumns} />
				</View>
			) : isNotFound ? (
				// Same wording as Web: renaming a list regenerates its slug, so a
				// stale link is a missing list rather than a broken app.
				<EmptyState
					icon={ListIcon}
					title="List not found"
					message="This list doesn't exist, or it isn't public."
				/>
			) : !list ? (
				<ErrorState message="Couldn't load this list." />
			) : reorderMode ? (
				<ReorderableItemGrid
					items={orderedItems}
					columns={numColumns}
					onReorder={moveItem}
					disabled={savingOrder}
					contentContainerStyle={reorderStyle}
					header={
						<Text className="pb-3 text-muted-foreground text-sm">
							Hold a poster to drag it, or use the arrows, then tap Done to
							save.
						</Text>
					}
				/>
			) : (
				<ShowProgressScope
					showIds={filteredItems
						.filter(
							(item) =>
								item.mediaType === "show" &&
								item.seasonNumber == null &&
								item.episodeNumber == null,
						)
						.map((item) => item.mediaId)}
				>
					<FlashList
						key={`grid-${numColumns}`}
						data={filteredItems}
						numColumns={numColumns}
						keyExtractor={(item) => item.id}
						// FlashList would otherwise follow the first match to its place in
						// the full List once a search or filter is cleared.
						maintainVisibleContentPosition={{ disabled: true }}
						renderItem={({ item }) => (
							<View className="flex-1 px-1 pb-3">
								<ListItemCard
									item={item}
									onRemove={handleRemove}
									onEditNote={() =>
										setNoteEditor({ item, text: item.notes ?? "" })
									}
								/>
							</View>
						)}
						contentContainerStyle={gridStyle}
						showsVerticalScrollIndicator={false}
						keyboardShouldPersistTaps="handled"
						refreshControl={
							<RefreshControl
								refreshing={refreshing}
								onRefresh={onRefresh}
								tintColor={themeColors.accent}
								colors={[themeColors.accent]}
							/>
						}
						onEndReachedThreshold={0.5}
						onEndReached={loadNextPage}
						ListHeaderComponent={
							<View className="gap-3 px-1 pb-4">
								<ListInfoCard {...list} showProgress={showProgress} isOwner />

								<ListItemsToolbar
									search={search}
									onSearchChange={setSearch}
									sort={sort}
									onSortPress={() => setSortVisible(true)}
									filter={filter}
									onFilterChange={setFilter}
									trailing={
										total > 1 ? (
											<Pressable
												onPress={startReorder}
												disabled={preparingReorder}
												className="flex-row items-center gap-1.5 rounded-full bg-background-subtle px-3 py-1.5"
											>
												{preparingReorder ? (
													<ActivityIndicator
														color={themeColors.mutedForeground}
														size="small"
													/>
												) : (
													<ListOrdered
														color={themeColors.mutedForeground}
														size={14}
													/>
												)}
												<Text
													className={cn(
														"font-medium text-sm",
														sort === "position"
															? "text-muted-foreground"
															: "text-muted-foreground/50",
													)}
												>
													Reorder
												</Text>
											</Pressable>
										) : null
									}
								/>
							</View>
						}
						ListEmptyComponent={
							// "No matches" is only true once every item was searched.
							query && !allLoaded ? null : isFiltered ? (
								<EmptyState
									title={LIST_NO_MATCHES_TITLE}
									message={LIST_NO_MATCHES_MESSAGE}
								/>
							) : (
								<EmptyState
									icon={ListIcon}
									title={LIST_EMPTY_TITLE}
									message={LIST_EMPTY_OWNER_MESSAGE}
								/>
							)
						}
						ListFooterComponent={
							// Card-shaped placeholders, not a spinner, while more load.
							isFetchingNextPage || isLoadingAll ? (
								<View className="px-3 pt-2">
									<PosterGridSkeleton rows={1} columns={numColumns} />
								</View>
							) : null
						}
					/>
				</ShowProgressScope>
			)}

			<ListSortSheet
				visible={sortVisible}
				onDismiss={() => setSortVisible(false)}
				value={sort}
				onChange={(next) => {
					// Reorder saves the Order sort; never prepare it from another one.
					setPreparingReorder(false);
					setSort(next);
				}}
			/>

			<AddItemsToListSheet
				key={shortcutRequest ?? "manual"}
				initialInput={slug === "watchlist" ? addInput : undefined}
				confirmBeforeAdd={slug === "watchlist" && !!addInput}
				visible={addVisible}
				onDismiss={() => {
					setAddVisible(false);
					router.setParams({ addInput: undefined, shortcutRequest: undefined });
				}}
				slug={slug}
				existingKeys={existingKeys}
			/>

			<KeyboardSheetModal
				visible={noteEditor !== null}
				onRequestClose={closeNoteEditor}
			>
				{noteEditor && (
					<KeyboardAvoidingView behavior="padding" style={noteSheetStyle}>
						<Pressable
							className="flex-1"
							onPress={closeNoteEditor}
							accessible={false}
						/>
						<View className="gap-4 rounded-t-2xl border border-border bg-card p-5">
							<Text className="font-display-bold text-lg">List item note</Text>
							<Text>
								{getItemLabel(listItemToMediaCardItem(noteEditor.item))}
							</Text>
							<TextField
								variant="subtle"
								multiline
								className="min-h-24"
								accessibilityLabel="Note"
								editable={!noteMutation.isPending}
								value={noteEditor.text}
								onChangeText={(text) => setNoteEditor({ ...noteEditor, text })}
							/>
							<Text className="text-muted-foreground text-sm">
								{noteVisibility === "private"
									? "Only you can read this note because this List is private."
									: noteVisibility === "public"
										? "Anyone who can view this List can read this note."
										: "This note follows the List’s visibility."}
							</Text>
							{noteTooLong && (
								<Text accessibilityLiveRegion="polite" className="text-sm">
									Use 1,000 characters or fewer.
								</Text>
							)}
							<Button
								disabled={noteTooLong || removingNote}
								label="Save note"
								loadingLabel="Saving…"
								loading={noteMutation.isPending && !removingNote}
								onPress={() => {
									setNoteAction("save");
									noteMutation.mutate(
										{
											path: { slug, itemId: noteEditor.item.id },
											body: { notes: noteEditor.text },
										},
										{ onSuccess: () => setNoteEditor(null) },
									);
								}}
							/>
							{noteEditor.item.notes && (
								<Button
									label="Remove note"
									loadingLabel="Removing…"
									variant="secondary"
									disabled={noteMutation.isPending}
									loading={removingNote}
									onPress={() => {
										setNoteAction("remove");
										noteMutation.mutate(
											{
												path: { slug, itemId: noteEditor.item.id },
												body: { notes: "" },
											},
											{ onSuccess: () => setNoteEditor(null) },
										);
									}}
								/>
							)}
							<Button
								label="Cancel"
								variant="ghost"
								disabled={noteMutation.isPending}
								onPress={closeNoteEditor}
							/>
						</View>
					</KeyboardAvoidingView>
				)}
			</KeyboardSheetModal>

			<ListEditorSheet
				visible={editorVisible}
				onDismiss={() => setEditorVisible(false)}
				isEditing
				initialName={list?.name ?? ""}
				initialDescription={list?.description ?? ""}
				onSave={handleSaveEdit}
				isSaving={updateList.isPending}
			/>
		</View>
	);
}
