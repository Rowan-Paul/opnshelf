import {
	type AchievementCase,
	achievementPath,
	achievementProgress,
} from "@opnshelf/api";
import { formatInstant } from "@opnshelf/api/time";
import { X } from "lucide-react-native";
import { useRef } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomSheetModal } from "@/components/ui/bottom-sheet-modal";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { shareLink } from "@/lib/share-link";
import { useThemeColors } from "@/theme/colors";
import { AchievementDisc } from "./AchievementDisc";

/** One case taken off the shelf, with Previous and Next inside its track. */
export function AchievementSheet({
	selected,
	cases,
	handle,
	isOwner,
	onSelect,
}: {
	selected: AchievementCase | undefined;
	/** The cases of the selected track that this viewer may see. */
	cases: AchievementCase[];
	handle: string;
	isOwner: boolean;
	onSelect: (tierKey: string | undefined) => void;
}) {
	// Keep the last case on screen while the sheet slides away.
	const shown = useRef({ selected, cases });
	if (selected) shown.current = { selected, cases };
	const close = () => onSelect(undefined);
	return (
		<BottomSheetModal visible={!!selected} onRequestClose={close}>
			<View className="flex-1 justify-end">
				<Pressable
					className="flex-1"
					accessibilityLabel="Close"
					onPress={close}
				/>
				{shown.current.selected && (
					<Details
						selected={shown.current.selected}
						cases={shown.current.cases}
						handle={handle}
						isOwner={isOwner}
						onSelect={onSelect}
					/>
				)}
			</View>
		</BottomSheetModal>
	);
}

function Details({
	selected: { achievement, tier, index },
	cases,
	handle,
	isOwner,
	onSelect,
}: {
	selected: AchievementCase;
	cases: AchievementCase[];
	handle: string;
	isOwner: boolean;
	onSelect: (tierKey: string | undefined) => void;
}) {
	const colors = useThemeColors();
	const insets = useSafeAreaInsets();
	const position = cases.findIndex((item) => item.tier.key === tier.key);
	const previous = cases[position - 1]?.tier.key;
	const next = cases[position + 1]?.tier.key;
	const progress = achievementProgress(achievement, tier);

	return (
		<View className="max-h-[92%] rounded-t-2xl border border-border bg-card">
			<ScrollView
				className="grow-0"
				contentContainerStyle={{
					alignItems: "center",
					gap: 16,
					paddingHorizontal: 20,
					paddingTop: 28,
					paddingBottom: insets.bottom + 20,
				}}
			>
				<AchievementDisc
					key={tier.key}
					achievement={achievement.key}
					achievementName={achievement.name}
					name={tier.name}
					tierIndex={index}
					unlocked={tier.unlocked}
				/>
				<View className="w-full items-center">
					<Text
						accessibilityRole="header"
						className="text-center text-display-3 text-foreground"
					>
						{tier.name}
					</Text>
					<Text className="mt-1 text-center text-muted-foreground">
						{tier.requirement}
					</Text>
					{tier.unlocked ? (
						<Text className="mt-3 text-center text-foreground">
							{tier.unlockedAt
								? `Unlocked ${formatInstant(tier.unlockedAt, "en-GB", {
										day: "numeric",
										month: "long",
										year: "numeric",
									})}`
								: "Unlocked before achievements arrived"}
						</Text>
					) : (
						<View className="mt-4 w-full gap-1.5">
							<View className="h-2 overflow-hidden rounded-full bg-background-strong">
								<View
									className="h-full bg-accent"
									style={{ width: `${progress.fraction * 100}%` }}
								/>
							</View>
							<Text className="text-center text-foreground text-sm">
								{progress.label}
							</Text>
						</View>
					)}
					{isOwner && tier.unlocked && !achievement.public && (
						<Text className="mt-3 text-center text-muted-foreground text-sm">
							Your Shelf is Private, so other people can't open this
							achievement.
						</Text>
					)}
				</View>
				{isOwner && tier.unlocked && achievement.public && (
					<Button
						label="Share"
						className="w-full"
						onPress={() =>
							shareLink({
								path: achievementPath(handle, tier.key),
								title: tier.name,
								surface: "achievement",
							})
						}
					/>
				)}
				{cases.length > 1 && (
					<View className="w-full flex-row gap-3">
						<Button
							label="Previous"
							variant="secondary"
							className="flex-1"
							disabled={!previous}
							onPress={() => previous && onSelect(previous)}
						/>
						<Button
							label="Next"
							variant="secondary"
							className="flex-1"
							disabled={!next}
							onPress={() => next && onSelect(next)}
						/>
					</View>
				)}
			</ScrollView>
			<Pressable
				accessibilityRole="button"
				accessibilityLabel="Close"
				className="absolute top-2 right-2 size-11 items-center justify-center"
				onPress={() => onSelect(undefined)}
			>
				<X color={colors.mutedForeground} size={22} />
			</Pressable>
		</View>
	);
}
