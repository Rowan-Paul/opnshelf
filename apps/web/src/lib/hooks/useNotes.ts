import {
	notesControllerDeleteNoteMutation,
	notesControllerGetNoteOptions,
	notesControllerGetNoteQueryKey,
	notesControllerGetUserNotesQueryKey,
	notesControllerUpsertNoteMutation,
	withWriteDeadline,
} from "@opnshelf/api";
import {
	hashKey,
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

interface UseNoteOptions {
	userDid: string;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

function resolveMediaType(
	mediaType: "movie" | "show",
	seasonNumber?: number,
	episodeNumber?: number,
) {
	return episodeNumber != null
		? "episode"
		: seasonNumber != null
			? "season"
			: mediaType;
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

export function useNote({
	userDid,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseNoteOptions) {
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	return useQuery({
		...notesControllerGetNoteOptions({
			path: { userDid },
			query: {
				mediaType: resolvedMediaType,
				mediaId,
				seasonNumber,
				episodeNumber,
			},
		}),
		enabled: !!userDid,
	});
}

interface UseUpsertNoteOptions {
	userDid: string;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

export function useUpsertNote({
	userDid,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseUpsertNoteOptions) {
	const queryClient = useQueryClient();
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const noteKey = notesControllerGetNoteQueryKey({
		path: { userDid },
		query: {
			mediaType: resolvedMediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		},
	});

	return useMutation({
		// A save can finish after the User has moved to another episode. The full
		// key keeps its answer out of that episode's cache.
		mutationKey: ["notes", "upsert", ...noteKey],
		// Writes for one note take turns, so a late answer cannot undo a newer one.
		// The deadline keeps one that never answers from blocking the rest.
		scope: { id: hashKey(noteKey) },
		...withWriteDeadline(notesControllerUpsertNoteMutation()),
		onSuccess: (saved) => {
			toast.success("Note saved");
			// The refetch below can fail, and must not leave the old note behind.
			queryClient.setQueryData(noteKey, saved);
			queryClient.invalidateQueries({ queryKey: noteKey });
			invalidateUserNotesQueries(queryClient, userDid);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to save note",
			);
			// The write may still have landed, so read what is there now.
			queryClient.invalidateQueries({ queryKey: noteKey });
			invalidateUserNotesQueries(queryClient, userDid);
		},
	});
}

interface UseDeleteNoteOptions {
	userDid: string;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
}

export function useDeleteNote({
	userDid,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseDeleteNoteOptions) {
	const queryClient = useQueryClient();
	const resolvedMediaType = resolveMediaType(
		mediaType,
		seasonNumber,
		episodeNumber,
	);

	const noteKey = notesControllerGetNoteQueryKey({
		path: { userDid },
		query: {
			mediaType: resolvedMediaType,
			mediaId,
			seasonNumber,
			episodeNumber,
		},
	});

	return useMutation({
		mutationKey: ["notes", "delete", ...noteKey],
		scope: { id: hashKey(noteKey) },
		...withWriteDeadline(notesControllerDeleteNoteMutation()),
		onSuccess: () => {
			toast.success("Note deleted");
			queryClient.setQueryData(noteKey, null);
			queryClient.invalidateQueries({ queryKey: noteKey });
			invalidateUserNotesQueries(queryClient, userDid);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to delete note",
			);
			queryClient.invalidateQueries({ queryKey: noteKey });
			invalidateUserNotesQueries(queryClient, userDid);
		},
	});
}

/**
 * Whether this note is being saved or deleted, by any dialog. A mutation's own
 * `isPending` starts over when its dialog moves to another title and back.
 */
export function useIsNoteWriting({
	userDid,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
}: UseNoteOptions) {
	const scopeId = hashKey(
		notesControllerGetNoteQueryKey({
			path: { userDid },
			query: {
				mediaType: resolveMediaType(mediaType, seasonNumber, episodeNumber),
				mediaId,
				seasonNumber,
				episodeNumber,
			},
		}),
	);
	return (
		useIsMutating({
			predicate: (mutation) => mutation.options.scope?.id === scopeId,
		}) > 0
	);
}
