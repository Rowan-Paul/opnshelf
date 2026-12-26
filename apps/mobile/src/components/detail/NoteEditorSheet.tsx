import { useNoteDraft } from "@opnshelf/api";
import { Trash2, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Button } from "@/components/ui/button";
import { KeyboardSheetModal } from "@/components/ui/keyboard-sheet-modal";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { useDetailLayoutLock } from "@/lib/detail-layout-lock";
import { useTwStyle } from "@/lib/use-tw-style";
import { useThemeColors } from "@/theme/colors";

interface NoteEditorSheetProps {
	visible: boolean;
	onDismiss: () => void;
	/** Existing note content when editing; empty when writing a new one. */
	initialContent?: string;
	/** Whether the sheet is editing an existing note (vs. writing a new one). */
	isEditing?: boolean;
	/** Return whether the note was saved to have the sheet close itself then, and
	 *  keep the text otherwise. Without a result the caller closes it. */
	onSave: ((content: string) => void) | ((content: string) => Promise<boolean>);
	/** Provided only when editing — deletes the note being edited. */
	onDelete?: () => void;
	isSaving?: boolean;
	isDeleting?: boolean;
}

/**
 * Bottom-anchored modal for writing or editing the single freeform note on a
 * media item. Sibling of `ReviewEditorSheet`, but a note is content-only (no
 * title) and one-per-item. `TextInput`/`Modal` are RN-core so `className`
 * works directly.
 */
export function NoteEditorSheet({
	visible,
	onDismiss,
	initialContent = "",
	isEditing = false,
	onSave,
	onDelete,
	isSaving = false,
	isDeleting = false,
}: NoteEditorSheetProps) {
	const colors = useThemeColors();
	useDetailLayoutLock(visible);
	// Once the User has typed, their text stays and a saved note they have not
	// seen shows as `newerNote`, before a save replaces it. Callers key the sheet
	// by title and User, so a draft never needs another owner here.
	const { content, setContent, newerNote, noteWasDeleted, takeNewerNote } =
		useNoteDraft({
			open: visible,
			owner: "",
			saved: initialContent,
			writing: isSaving || isDeleting,
		});
	// The keyboard controller's KeyboardAvoidingView is third-party, so resolve
	// its layout classes to a style object (Uniwind className only works on
	// RN-core components).
	const avoidingStyle = useTwStyle("flex-1 justify-end");

	// Every open and close starts a new opening. A save that finishes in a later
	// one, or after the sheet moved to another title, leaves the sheet alone.
	const opening = useRef(0);
	const [submitted, setSubmitted] = useState(false);
	useEffect(() => {
		if (!visible) return;
		return () => {
			opening.current += 1;
			setSubmitted(false);
		};
	}, [visible]);
	// The sheet closes once its save works, which would drop anything typed after
	// the press. A save from an earlier opening closes nothing, so it locks nothing.
	const isLocked = submitted && (isSaving || isDeleting);
	// `isSaving` arrives with the next render, too late for a second press.
	const sending = useRef(false);
	const handleSave = async () => {
		if (sending.current) return;
		sending.current = true;
		setSubmitted(true);
		const token = opening.current;
		try {
			const saved = await onSave(content);
			if (saved === true && opening.current === token) onDismiss();
		} finally {
			sending.current = false;
		}
	};

	const canSave = content.trim().length > 0 && !isSaving && !isDeleting;

	return (
		<KeyboardSheetModal visible={visible} onRequestClose={onDismiss}>
			<KeyboardAvoidingView behavior="padding" style={avoidingStyle}>
				<Pressable className="flex-1" onPress={onDismiss} />
				<View className="gap-4 rounded-t-2xl border border-border bg-card p-5">
					<View className="flex-row items-center justify-between">
						<Text className="font-display-bold text-foreground text-lg">
							{isEditing ? "Edit note" : "Add a note"}
						</Text>
						<Pressable hitSlop={8} onPress={onDismiss}>
							<X color={colors.mutedForeground} size={22} />
						</Pressable>
					</View>

					<TextField
						variant="subtle"
						multiline
						className="min-h-36"
						value={content}
						onChangeText={setContent}
						editable={!isLocked}
						placeholder="Your thoughts about this title…"
						maxLength={20000}
					/>

					{newerNote ? (
						<View
							accessibilityLiveRegion="polite"
							className="gap-2 rounded-lg border border-border p-3"
						>
							<Text className="font-medium text-foreground text-sm">
								Your saved note has changed. Saving replaces it:
							</Text>
							<ScrollView className="max-h-24">
								<Text className="text-muted-foreground text-sm">
									{newerNote}
								</Text>
							</ScrollView>
							<Pressable
								accessibilityRole="button"
								onPress={takeNewerNote}
								className="self-start rounded-lg border border-border px-4 py-2.5"
							>
								<Text className="font-semibold text-accent-text text-sm">
									Use saved note
								</Text>
							</Pressable>
						</View>
					) : null}

					{noteWasDeleted ? (
						<Text
							accessibilityLiveRegion="polite"
							className="rounded-lg border border-border p-3 text-foreground text-sm"
						>
							Your saved note was deleted. Saving adds it again.
						</Text>
					) : null}

					{isEditing && onDelete ? (
						<Button
							label="Delete note"
							variant="destructive"
							loading={isDeleting}
							disabled={isSaving}
							leading={<Trash2 color={colors.destructive} size={18} />}
							onPress={onDelete}
						/>
					) : null}

					<Button
						label={newerNote ? "Replace saved note" : "Save"}
						loadingLabel="Saving…"
						loading={isSaving}
						disabled={!canSave}
						onPress={() => void handleSave()}
					/>
				</View>
			</KeyboardAvoidingView>
		</KeyboardSheetModal>
	);
}
