import {
	getErrorMessage,
	type NoteResponseDto,
	notesControllerDeleteNoteMutation,
	notesControllerGetNoteQueryKey,
	notesControllerUpsertNoteMutation,
	type UserNoteDto,
	withWriteDeadline,
} from "@opnshelf/api";
import { formatInstant, NUMERIC_DATE } from "@opnshelf/api/time";
import { hashKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, StickyNote, Trash2 } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { NoteEditorSheet } from "@/components/detail/NoteEditorSheet";
import { ProfileContentCard } from "@/components/profile/ProfileContentCard";
import { useDialog } from "@/components/ui/dialog";
import { canLoadMore, LoadMoreFooter } from "@/components/ui/load-more";
import { ReviewsSkeleton } from "@/components/ui/skeletons";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useToast } from "@/components/ui/toast";
import { mediaHref } from "@/lib/media-href";
import { useEndReached } from "@/lib/use-end-reached";
import { cacheNote, invalidateUserNotesQueries } from "@/lib/use-note";
import { useInfiniteProfileNotes } from "@/lib/use-public-profile";
import { useSheetOpening } from "@/lib/use-sheet-opening";
import { useThemeColors } from "@/theme/colors";

/**
 * Notes tab: the user's notes, loaded page by page as the reader scrolls (the
 * enclosing screen's `EndReachedScrollView` drives it). The owner can edit
 * (note editor sheet) and delete each note, mirroring the web Notes page.
 */
export function NotesTab({
	userDid,
	isOwner,
}: {
	userDid: string;
	isOwner: boolean;
}) {
	const {
		data,
		isLoading,
		isError,
		fetchNextPage,
		hasNextPage,
		isFetchingNextPage,
		isFetchNextPageError,
	} = useInfiniteProfileNotes(userDid);

	const loaded = data?.pages.flatMap((page) => page.items) ?? [];
	// A refresh can drop the note being edited, deleted elsewhere or pushed to a
	// page that is not loaded. Its row stays until the editor closes, or the
	// draft would go with it.
	const [editingId, setEditingId] = useState<string | null>(null);
	const lastEdited = useRef<{ userDid: string; note: UserNoteDto } | null>(
		null,
	);
	const current = loaded.find((note) => note.id === editingId);
	if (current) lastEdited.current = { userDid, note: current };
	const last = lastEdited.current;
	const dropped =
		!current && last?.note.id === editingId && last?.userDid === userDid
			? last?.note
			: undefined;
	const notes = dropped ? [...loaded, dropped] : loaded;
	const loadMore = { hasNextPage, isFetchingNextPage, isFetchNextPageError };
	useEndReached(() => {
		if (canLoadMore(loadMore)) void fetchNextPage();
	});

	return (
		<View className="gap-4 px-4 pt-4 pb-12">
			<Text className="text-display-2 text-foreground">Notes</Text>

			{isLoading ? (
				<ReviewsSkeleton />
			) : isError && notes.length === 0 ? (
				<ErrorState message="Couldn't load notes." />
			) : notes.length === 0 ? (
				<EmptyState
					icon={StickyNote}
					message={
						isOwner ? "You haven't written any notes yet." : "No notes yet."
					}
				/>
			) : (
				<View className="gap-3">
					{notes.map((note) => (
						<NoteCard
							key={note.id}
							note={note}
							isOwner={isOwner}
							userDid={userDid}
							onEditingChange={setEditingId}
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

function NoteCard({
	note,
	isOwner,
	userDid,
	onEditingChange,
}: {
	note: UserNoteDto;
	isOwner: boolean;
	userDid: string;
	onEditingChange: (noteId: string | null) => void;
}) {
	const colors = useThemeColors();
	const { showDialog } = useDialog();
	const queryClient = useQueryClient();
	const toast = useToast();
	const editor = useSheetOpening();
	useEffect(() => {
		if (!editor.visible) return;
		onEditingChange(note.id);
		return () => onEditingChange(null);
	}, [editor.visible, note.id, onEditingChange]);

	const noteKey = notesControllerGetNoteQueryKey({
		path: { userDid },
		query: {
			mediaType: note.mediaType,
			mediaId: note.mediaId,
			seasonNumber: note.seasonNumber,
			episodeNumber: note.episodeNumber,
		},
	});
	// Shared with `useNote`, so this note's writes take turns across screens.
	const scope = { id: hashKey(noteKey) };

	// The list plus this item's own note query, so the detail screen's note
	// button reflects the change too.
	const refresh = () => {
		invalidateUserNotesQueries(queryClient, userDid);
		void queryClient.invalidateQueries({ queryKey: noteKey });
	};
	const apply = (saved: NoteResponseDto | null) => {
		cacheNote(queryClient, userDid, note.id, noteKey, saved);
		refresh();
	};

	// The cache is written here, not in the `mutate` calls below: a call's own
	// callbacks are dropped when the User leaves the tab before the answer.
	const upsertMutation = useMutation({
		mutationKey: ["notes", note.id, "update"],
		...withWriteDeadline(notesControllerUpsertNoteMutation()),
		scope,
		onSuccess: (saved) => apply(saved),
		// A write that timed out may still have landed.
		onError: refresh,
	});
	const deleteMutation = useMutation({
		mutationKey: ["notes", note.id, "delete"],
		...withWriteDeadline(notesControllerDeleteNoteMutation()),
		scope,
		onSuccess: () => apply(null),
		onError: refresh,
	});

	const handleSave = (content: string) => {
		const trimmed = content.trim();
		if (!trimmed) return;
		// A save that finishes after a close or reopen leaves the sheet alone.
		const closeEditor = editor.closeIfCurrent();
		upsertMutation.mutate(
			{
				body: {
					mediaType: note.mediaType,
					mediaId: note.mediaId,
					seasonNumber: note.seasonNumber,
					episodeNumber: note.episodeNumber,
					content: trimmed,
				},
			},
			{
				onSuccess: () => {
					closeEditor();
					toast.success("Note saved");
				},
				onError: (error) =>
					toast.error(getErrorMessage(error, "Failed to save note")),
			},
		);
	};

	const performDelete = () =>
		deleteMutation.mutate(
			{ path: { noteId: note.id } },
			{
				onSuccess: () => toast.success("Note deleted"),
				onError: (error) =>
					toast.error(getErrorMessage(error, "Failed to delete note")),
			},
		);

	const confirmDelete = () =>
		showDialog({
			title: "Delete note?",
			description: `This permanently deletes your note for "${note.mediaLabel || "this title"}". This can't be undone.`,
			actions: [
				{ label: "Cancel" },
				{ label: "Delete", variant: "destructive", onPress: performDelete },
			],
		});

	return (
		<>
			<ProfileContentCard
				posterUrl={
					note.posterPath
						? `https://image.tmdb.org/t/p/w300${note.posterPath}`
						: undefined
				}
				href={mediaHref(note)}
				title={note.mediaLabel || "Unknown title"}
				meta={formatInstant(note.updatedAt, undefined, NUMERIC_DATE)}
				headerRight={
					isOwner ? (
						<View className="flex-row gap-1">
							<Pressable
								hitSlop={8}
								accessibilityRole="button"
								accessibilityLabel="Edit note"
								onPress={editor.open}
								className="size-8 items-center justify-center rounded-md"
							>
								<Pencil color={colors.mutedForeground} size={16} />
							</Pressable>
							<Pressable
								hitSlop={8}
								accessibilityRole="button"
								accessibilityLabel="Delete note"
								disabled={deleteMutation.isPending}
								onPress={confirmDelete}
								className="size-8 items-center justify-center rounded-md"
							>
								{deleteMutation.isPending ? (
									<ActivityIndicator size="small" color={colors.destructive} />
								) : (
									<Trash2 color={colors.destructive} size={16} />
								)}
							</Pressable>
						</View>
					) : undefined
				}
			>
				<Text className="text-foreground text-sm leading-5" numberOfLines={5}>
					{note.content}
				</Text>
			</ProfileContentCard>

			{isOwner ? (
				<NoteEditorSheet
					visible={editor.visible}
					onDismiss={editor.close}
					isEditing
					initialContent={note.content}
					onSave={handleSave}
					onDelete={() => {
						editor.close();
						confirmDelete();
					}}
					isSaving={upsertMutation.isPending}
					isDeleting={deleteMutation.isPending}
				/>
			) : null}
		</>
	);
}
