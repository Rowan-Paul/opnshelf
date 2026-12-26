import type { ListsForItemDto, PendingListAddDto } from "@opnshelf/api";
import { Check, X } from "lucide-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { ListRowsSkeleton } from "@/components/ui/skeletons";
import { Text } from "@/components/ui/text";
import { cn } from "@/lib/cn";
import { useDetailLayoutLock } from "@/lib/detail-layout-lock";
import { useThemeColors } from "@/theme/colors";

/**
 * Bottom sheet listing the user's lists with membership checkmarks for one
 * media item. Tapping a row toggles the item in/out of that list (optimistic,
 * handled by the parent's `useListMembership`).
 */
export function AddToListSheet({
	visible,
	onDismiss,
	memberships,
	isLoading,
	isLoadError,
	onRetry,
	onToggle,
	pendingRetry,
	cancelPendingAdd,
}: {
	visible: boolean;
	onDismiss: () => void;
	memberships: ListsForItemDto[];
	isLoading?: boolean;
	/** The Lists could not be read, which is not the same as having none. */
	isLoadError?: boolean;
	onRetry?: () => void;
	onToggle: (slug: string, isInList: boolean) => void;
	pendingRetry?: (slug: string) => PendingListAddDto | undefined;
	cancelPendingAdd?: (slug: string) => void;
}) {
	const colors = useThemeColors();
	useDetailLayoutLock(visible);
	return (
		<BottomSheetModal visible={visible} onRequestClose={onDismiss}>
			<View className="flex-1 justify-end">
				<Pressable className="flex-1" onPress={onDismiss} />
				<View className="max-h-[70%] gap-3 rounded-t-2xl border border-border bg-card p-5">
					<View className="flex-row items-center justify-between">
						<Text className="font-display-bold text-foreground text-lg">
							Add to list
						</Text>
						<Pressable hitSlop={8} onPress={onDismiss}>
							<X color={colors.mutedForeground} size={22} />
						</Pressable>
					</View>

					{isLoading ? (
						<ListRowsSkeleton rows={2} />
					) : isLoadError ? (
						<View className="items-start gap-3 py-4">
							<Text className="text-muted-foreground text-sm">
								Couldn’t load your lists.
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
					) : memberships.length === 0 ? (
						<Text className="py-4 text-muted-foreground text-sm">
							You have no lists yet. Create one from the Lists screen.
						</Text>
					) : (
						<ScrollView showsVerticalScrollIndicator={false}>
							<View className="gap-2">
								{memberships.map((list) => {
									const pending = pendingRetry?.(list.listSlug);
									return (
										<Pressable
											key={list.listSlug}
											onPress={() =>
												pending?.status === "queued"
													? cancelPendingAdd?.(list.listSlug)
													: onToggle(list.listSlug, list.isInList)
											}
											disabled={!!pending && pending.status !== "queued"}
											className="flex-row items-center gap-3 rounded-lg border border-border p-3"
										>
											<View
												className={cn(
													"size-6 items-center justify-center rounded-md border",
													!pending && list.isInList
														? "border-primary bg-primary"
														: "border-border",
												)}
											>
												{!pending && list.isInList ? (
													<Check
														color={colors.accentForeground}
														size={16}
														strokeWidth={3}
													/>
												) : null}
											</View>
											<Text
												className="flex-1 font-medium text-foreground text-sm"
												numberOfLines={1}
											>
												{list.listName}
											</Text>
											{pending ? (
												<Text className="text-muted-foreground text-xs">
													{pending.status === "queued"
														? "Pending · Cancel"
														: pending.status === "running"
															? "Retrying…"
															: "Save unconfirmed"}
												</Text>
											) : null}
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
