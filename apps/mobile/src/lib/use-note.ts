import {
	type NoteResponseDto,
	notesControllerDeleteNoteMutation,
	notesControllerGetNoteOptions,
	notesControllerGetNoteQueryKey,
	notesControllerGetUserNotesQueryKey,
	notesControllerUpsertNoteMutation,
	type PaginatedNotesResponseDto,
	withWriteDeadline,
} from "@opnshelf/api";
import {
	hashKey,
	type InfiniteData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";

interface NoteTarget {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	/**
	 * Defaults to true. A grid of posters mounts one of these per card, which is
	 * enough requests at once to trip the API's rate limit, so a card passes
	 * false until the user actually opens its quick actions.
	 */
	enabled?: boolean;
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

/** Refresh every paginated notes view for one user, including infinite caches. */
export function invalidateUserNotesQueries(
	queryClient: ReturnType<typeof useQueryClient>,
	userDid: string,
) {
	if (!userDid) return;
	queryClient.invalidateQueries({
		queryKey: notesControllerGetUserNotesQueryKey({ path: { userDid } }),
	});
}

/**
 * Put a note's new state (`null` once deleted) in its own cache entry and in the
 * loaded profile pages. Editors read from both, and the refetch that follows a
 * write can fail, which must not leave the old note behind.
 */
export function cacheNote(
	queryClient: ReturnType<typeof useQueryClient>,
	userDid: string,
	noteId: string,
	noteKey: ReturnType<typeof notesControllerGetNoteQueryKey>,
	saved: NoteResponseDto | null,
) {
	queryClient.setQueryData(noteKey, saved);
	const patch = (
		page: PaginatedNotesResponseDto,
	): PaginatedNotesResponseDto => ({
		...page,
		items: page.items.flatMap((item) =>
			item.id !== noteId
				? [item]
				: saved
					? [{ ...item, content: saved.content, updatedAt: saved.updatedAt }]
					: [],
		),
	});
	queryClient.setQueriesData<
		PaginatedNotesResponseDto | InfiniteData<PaginatedNotesResponseDto>
	>(
		{ queryKey: notesControllerGetUserNotesQueryKey({ path: { userDid } }) },
		(data) =>
			data && "pages" in data
				? { ...data, pages: data.pages.map(patch) }
				: data && patch(data),
	);
}

/**
 * The current user's single freeform note for a media item, plus upsert/delete
 * operations. Mirrors the web `useNote`/`useUpsertNote`/`useDeleteNote` hooks
 * over the shared `@opnshelf/api` note procedures — a note is one-per-item
 * (upsert), distinct from the zero-or-many long-form reviews in `use-review`.
 */
export function useNote(target: NoteTarget) {
	const { user, isAuthenticated } = useAuth();
	const userDid = user?.did ?? "";
	const queryClient = useQueryClient();
	const toast = useToast();

	const resolvedMediaType = resolveMediaType(
		target.mediaType,
		target.seasonNumber,
		target.episodeNumber,
	);

	const query = {
		mediaType: resolvedMediaType,
		mediaId: target.mediaId,
		seasonNumber: target.seasonNumber,
		episodeNumber: target.episodeNumber,
	};

	const noteKey = notesControllerGetNoteQueryKey({ path: { userDid }, query });

	const noteQuery = useQuery({
		...notesControllerGetNoteOptions({ path: { userDid }, query }),
		enabled:
			isAuthenticated &&
			!!userDid &&
			!!target.mediaId &&
			target.enabled !== false,
	});

	const note = noteQuery.data ?? null;

	const invalidate = () => {
		queryClient.invalidateQueries({ queryKey: noteKey });
		invalidateUserNotesQueries(queryClient, userDid);
	};

	// Writes for one note take turns, whichever editor sends them, so a late
	// answer cannot undo a newer one. The deadline keeps one that never answers
	// from blocking the rest.
	const scope = { id: hashKey(noteKey) };

	const upsertMutation = useMutation({
		mutationKey: ["notes", "upsert", ...noteKey],
		scope,
		...withWriteDeadline(notesControllerUpsertNoteMutation()),
	});

	const deleteMutation = useMutation({
		mutationKey: ["notes", "delete", ...noteKey],
		scope,
		...withWriteDeadline(notesControllerDeleteNoteMutation()),
	});

	/** Create or update the note for this media item. Resolves to whether it was
	 *  saved, so an editor can keep the text when it was not. */
	const saveNote = async (content: string): Promise<boolean> => {
		if (!isAuthenticated) return false;
		const trimmed = content.trim();
		if (!trimmed) return false;
		try {
			const saved = await upsertMutation.mutateAsync({
				body: {
					mediaType: resolvedMediaType,
					mediaId: target.mediaId,
					seasonNumber: target.seasonNumber,
					episodeNumber: target.episodeNumber,
					content: trimmed,
				},
			});
			cacheNote(queryClient, userDid, saved.id, noteKey, saved);
			void Haptics.notificationAsync(
				Haptics.NotificationFeedbackType.Success,
			).catch(() => {});
			toast.success("Note saved");
			return true;
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to save");
			return false;
		} finally {
			invalidate();
		}
	};

	/** Delete the note for this media item. */
	const deleteNote = async () => {
		if (!isAuthenticated || !note?.id) return;
		try {
			await deleteMutation.mutateAsync({ path: { noteId: note.id } });
			cacheNote(queryClient, userDid, note.id, noteKey, null);
			void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
				() => {},
			);
			toast.success("Note deleted");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to delete");
		} finally {
			invalidate();
		}
	};

	return {
		note,
		isAuthenticated,
		isLoading: noteQuery.isLoading,
		/** Whether the read has answered. Until then `note` is null either way, and
		 *  saving would replace a note the user has not seen. */
		isKnown: noteQuery.data !== undefined,
		isError: noteQuery.isError,
		refetch: noteQuery.refetch,
		saveNote,
		deleteNote,
		isSaving: upsertMutation.isPending,
		isDeleting: deleteMutation.isPending,
	};
}
