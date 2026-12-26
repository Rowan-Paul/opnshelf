import { Trash2, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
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
	onSave: (content: string) => void;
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
	const [content, setContent] = useState(initialContent);
	// The keyboard controller's KeyboardAvoidingView is third-party, so resolve
	// its layout classes to a style object (Uniwind className only works on
	// RN-core components).
	const avoidingStyle = useTwStyle("flex-1 justify-end");

	// Fill the field when the sheet opens. A newer note that arrives while it is
	// open only shows if the User has not typed: their text is never replaced.
	const filledWith = useRef<string | null>(null);
	useEffect(() => {
		if (!visible) {
			filledWith.current = null;
			return;
		}
		const previous = filledWith.current;
		filledWith.current = initialContent;
		setContent((current) =>
			previous === null || current === previous ? initialContent : current,
		);
	}, [visible, initialContent]);

	const canSave = content.trim().length > 0 && !isSaving;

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
						placeholder="Your thoughts about this title…"
						maxLength={20000}
					/>

					{isEditing && onDelete ? (
						<Button
							label="Delete note"
							variant="destructive"
							loading={isDeleting}
							leading={<Trash2 color={colors.destructive} size={18} />}
							onPress={onDelete}
						/>
					) : null}

					<Button
						label="Save"
						loadingLabel="Saving…"
						loading={isSaving}
						disabled={!canSave}
						onPress={() => onSave(content)}
					/>
				</View>
			</KeyboardAvoidingView>
		</KeyboardSheetModal>
	);
}
