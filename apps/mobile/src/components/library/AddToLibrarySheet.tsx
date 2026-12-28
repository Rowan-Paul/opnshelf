import { Check, Disc, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { Text } from "@/components/ui/text";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { useDetailLayoutLock } from "@/lib/detail-layout-lock";
import { LIBRARY_FORMATS, type LibraryFormat } from "@/lib/use-library";
import { useThemeColors } from "@/theme/colors";

/**
 * Bottom sheet to mark which Formats the user owns an item in. Mirrors
 * AddToListSheet, but the axis is Format and there's an optional box-set field
 * applied to formats added while it's filled.
 */
export function AddToLibrarySheet({
	visible,
	onDismiss,
	ownedFormats,
	isLoading,
	isLoadError,
	onRetry,
	onToggle,
}: {
	visible: boolean;
	onDismiss: () => void;
	ownedFormats: Set<LibraryFormat>;
	isLoading?: boolean;
	/** What is owned could not be read, which is not the same as nothing. */
	isLoadError?: boolean;
	onRetry?: () => void;
	onToggle: (format: LibraryFormat, boxSet?: string) => void;
}) {
	const colors = useThemeColors();
	useDetailLayoutLock(visible);
	const [boxSet, setBoxSet] = useState("");

	return (
		<BottomSheetModal visible={visible} onRequestClose={onDismiss}>
			<View className="flex-1 justify-end">
				<Pressable className="flex-1" onPress={onDismiss} />
				<View className="max-h-[80%] gap-3 rounded-t-2xl border border-border bg-card p-5">
					<View className="flex-row items-center justify-between">
						<Text className="font-display-bold text-foreground text-lg">
							Add to library
						</Text>
						<Pressable hitSlop={8} onPress={onDismiss}>
							<X color={colors.mutedForeground} size={22} />
						</Pressable>
					</View>

					<TextField
						label="Box set (optional)"
						placeholder="e.g. The Lord of the Rings Trilogy"
						value={boxSet}
						onChangeText={setBoxSet}
					/>

					{isLoadError ? (
						<View className="items-start gap-3 py-4">
							<Text className="text-muted-foreground text-sm">
								Couldn’t load your library.
							</Text>
							<Pressable
								accessibilityRole="button"
								onPress={onRetry}
								className="rounded-lg border border-border px-4 py-2.5"
							>
								<Text className="font-semibold text-accent-text text-sm">
									Try again
								</Text>
							</Pressable>
						</View>
					) : isLoading ? (
						<View className="gap-2">
							{Array.from({ length: 3 }, (_, i) => i).map((i) => (
								<View
									key={i}
									className="flex-row items-center gap-3 rounded-lg border border-border p-3"
								>
									<View className="size-6 rounded-md bg-background-subtle" />
									<View className="size-[18px] rounded bg-background-subtle" />
									<View className="h-3 w-2/5 rounded bg-background-subtle" />
								</View>
							))}
						</View>
					) : (
						<ScrollView showsVerticalScrollIndicator={false}>
							<View className="gap-2">
								{LIBRARY_FORMATS.map(({ value, label }) => {
									const isOwned = ownedFormats.has(value);
									return (
										<Pressable
											key={value}
											accessibilityRole="checkbox"
											accessibilityState={{ checked: isOwned }}
											accessibilityLabel={label}
											onPress={() => onToggle(value, boxSet)}
											className="flex-row items-center gap-3 rounded-lg border border-border p-3"
										>
											<View
												className={cn(
													"size-6 items-center justify-center rounded-md border",
													isOwned
														? "border-primary bg-primary"
														: "border-border",
												)}
											>
												{isOwned ? (
													<Check
														color={colors.accentForeground}
														size={16}
														strokeWidth={3}
													/>
												) : null}
											</View>
											<Disc color={colors.mutedForeground} size={18} />
											<Text className="flex-1 font-medium text-foreground text-sm">
												{label}
											</Text>
										</Pressable>
									);
								})}
							</View>
						</ScrollView>
					)}
				</View>
			</View>
		</BottomSheetModal>
	);
}
