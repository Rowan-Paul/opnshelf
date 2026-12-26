import { useNoteDraft } from "@opnshelf/api";
import { Loader2, Save, StickyNote, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LoadFailed } from "#/components/LoadFailed";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { useAuth } from "#/lib/auth-context";
import { useDialogOpening } from "#/lib/hooks/useDialogOpening";
import {
	useDeleteNote,
	useIsNoteWriting,
	useNote,
	useUpsertNote,
} from "#/lib/hooks/useNotes";
import { SubmitHotkey } from "#/lib/keyboard-shortcuts";

interface NoteDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	onSuccess?: () => void;
}

export function NoteDialog({
	open,
	onOpenChange,
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	onSuccess,
}: NoteDialogProps) {
	const { user } = useAuth();
	const userDid = user?.did ?? "";

	const {
		data: note,
		isError,
		refetch,
	} = useNote({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	// `null` means the read answered that there is no note. Until it answers,
	// saving would replace a note the User has not seen.
	const isKnown = note !== undefined;

	const upsertMutation = useUpsertNote({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});
	const deleteMutation = useDeleteNote({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});

	const isPending = useIsNoteWriting({
		userDid,
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});

	const dialogRef = useRef<HTMLDivElement>(null);
	const owner = [userDid, mediaType, mediaId, seasonNumber, episodeNumber].join(
		":",
	);

	// Once the User has typed, their text stays and a saved note they have not
	// seen shows as `newerNote`, before a save replaces it.
	const { content, setContent, newerNote, noteWasDeleted, takeNewerNote } =
		useNoteDraft({
			open: open && isKnown,
			owner,
			saved: note?.content ?? "",
			writing: isPending,
		});

	// Closing after a write that worked would drop anything typed after the press,
	// so the text is locked from the press until that write fails. A write from
	// before the dialog closed or moved to another title locks nothing.
	const [submitted, setSubmitted] = useState<symbol | null>(null);
	// The same lock for a second press before the next render.
	const sending = useRef<symbol | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `open` and `owner` are the triggers, not read inside
	useEffect(
		() => () => {
			sending.current = null;
			setSubmitted(null);
		},
		[open, owner],
	);
	const lockUntilFailed = (write: Promise<unknown>) => {
		const id = Symbol();
		sending.current = id;
		setSubmitted(id);
		write.catch(() => {
			if (sending.current !== id) return;
			sending.current = null;
			setSubmitted(null);
		});
	};

	// A closed dialog stays on screen until its animation ends. Nothing typed or
	// pressed then belongs to an opening.
	const canEdit = open && submitted === null;

	// Saving an empty text deletes the note. "Replace saved note" must not do that
	// to one the User has only just seen; Delete is there for it.
	const canSave =
		isKnown &&
		canEdit &&
		!isPending &&
		!(newerNote !== null && !content.trim());

	const startSave = useDialogOpening(open);

	// A save that finishes after the dialog closed or reopened leaves it alone.
	const closeOnSuccess = () => {
		const isCurrent = startSave();
		return () => {
			if (isCurrent()) onOpenChange(false);
			onSuccess?.();
		};
	};

	const handleSave = () => {
		if (sending.current) return;
		const close = closeOnSuccess();
		if (!content.trim()) {
			if (note?.id) {
				lockUntilFailed(
					deleteMutation.mutateAsync(
						{ path: { noteId: note.id } },
						{ onSuccess: close },
					),
				);
			} else {
				close();
			}
			return;
		}
		lockUntilFailed(
			upsertMutation.mutateAsync(
				{
					body: {
						mediaType:
							episodeNumber != null
								? "episode"
								: seasonNumber != null
									? "season"
									: mediaType,
						mediaId,
						seasonNumber,
						episodeNumber,
						content: content.trim(),
					},
				},
				{ onSuccess: close },
			),
		);
	};

	const handleDelete = () => {
		if (!note?.id || sending.current) return;
		lockUntilFailed(
			deleteMutation.mutateAsync(
				{ path: { noteId: note.id } },
				{ onSuccess: closeOnSuccess() },
			),
		);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent ref={dialogRef} className="sm:max-w-lg">
				<SubmitHotkey
					target={dialogRef}
					enabled={open && canSave}
					onSubmit={handleSave}
				/>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<StickyNote className="size-4 text-(--accent)" />
						{!isKnown ? "Note" : note?.content ? "Edit Note" : "Add a Note"}
					</DialogTitle>
					<DialogDescription className="sr-only">
						Add or edit a personal note for this title.
					</DialogDescription>
				</DialogHeader>
				{isKnown ? (
					<textarea
						value={content}
						onChange={(e) => setContent(e.target.value)}
						readOnly={!canEdit}
						placeholder="Write your thoughts about this..."
						className="input min-h-[140px] w-full resize-none text-sm"
						maxLength={5000}
						autoFocus
					/>
				) : isError ? (
					<LoadFailed
						message="Couldn’t load your note."
						onRetry={() => void refetch()}
					/>
				) : (
					<output
						aria-label="Loading your note"
						className="block min-h-[140px] w-full animate-pulse rounded-md bg-(--background-subtle)"
					/>
				)}
				{newerNote && (
					<div
						role="alert"
						className="space-y-2 rounded-md border border-(--border) p-3 text-sm"
					>
						<p className="font-medium">
							Your saved note has changed. Saving replaces it:
						</p>
						<p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-(--foreground-muted)">
							{newerNote}
						</p>
						<button
							type="button"
							onClick={takeNewerNote}
							className="btn btn-secondary btn-sm"
						>
							Use saved note
						</button>
					</div>
				)}
				{noteWasDeleted && (
					<p
						role="alert"
						className="rounded-md border border-(--border) p-3 text-sm"
					>
						Your saved note was deleted. Saving adds it again.
					</p>
				)}
				<div className="flex items-center justify-between">
					<span className="text-(--foreground-subtle) text-xs">
						{isKnown ? `${content.length}/5000` : null}
					</span>
					<div className="flex gap-2">
						{note?.id && (
							<button
								type="button"
								onClick={handleDelete}
								disabled={!canEdit || isPending}
								className="btn btn-ghost btn-sm gap-1 text-destructive hover:text-destructive"
							>
								{deleteMutation.isPending && (
									<Loader2 className="size-3.5 animate-spin" />
								)}
								Delete
							</button>
						)}
						<button
							type="button"
							onClick={() => onOpenChange(false)}
							className="btn btn-secondary btn-sm gap-1"
						>
							<X className="size-3.5" />
							Cancel
						</button>
						<button
							type="button"
							onClick={handleSave}
							disabled={!canSave}
							aria-busy={isPending}
							className="btn btn-primary btn-sm gap-1"
						>
							{upsertMutation.isPending ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<Save className="size-3.5" />
							)}
							{newerNote ? "Replace saved note" : "Save"}
						</button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
