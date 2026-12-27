import {
	type AchievementCase,
	achievementArtwork,
	achievementProgress,
	achievementShelf,
	achievementsControllerGetAchievementsOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { type Ref, useCallback, useRef, useState } from "react";
import {
	Pressable,
	Text as RNText,
	View,
	type ViewInstance,
} from "react-native";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useWideLayout } from "@/lib/use-wide-layout";
import { useThemeColors } from "@/theme/colors";
import { useShellColor } from "./AchievementDisc";
import { AchievementSheet } from "./AchievementSheet";

const CASE_HEIGHT = 162;
/** Room for the name between the band and the number, before it is rotated. */
const NAME_LENGTH = 116;
/**
 * iOS drops a sheet presented while another one closes, so a linked case waits
 * for the screen change and the previous screen's sheet.
 */
const LINK_DELAY_MS = 1000;

/**
 * A profile's Achievements as a shelf of disc cases, one per tier. Owners see
 * all of them, empty until unlocked; other people see only unlocked cases, and
 * no section at all when there are none.
 */
export function AchievementShelf({
	handle,
	did,
	isOwner,
	openTier,
	onClose,
	ref,
}: {
	handle: string;
	/** Shared links name the User by DID (ADR 0067). */
	did: string;
	isOwner: boolean;
	/** Tier key from a shared link, opened once it is on the shelf. */
	openTier?: string;
	onClose?: () => void;
	/** The section itself, for a screen that scrolls to it. */
	ref?: Ref<ViewInstance>;
}) {
	const columnWidth = useWideLayout() ? "33.33%" : "50%";
	const { data, isPending, isError, isFetchedAfterMount, refetch } = useQuery(
		achievementsControllerGetAchievementsOptions({ path: { handle } }),
	);
	const [selectedKey, setSelectedKey] = useState<string>();
	const linkTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useFocusEffect(
		useCallback(() => {
			// The owner may have made the Shelf Private since it was cached.
			void refetch({ cancelRefetch: false });
			if (openTier)
				linkTimer.current = setTimeout(
					() => setSelectedKey(openTier),
					LINK_DELAY_MS,
				);
			// A link opens the next screen on top of this one, and an open sheet
			// would cover it.
			return () => {
				clearTimeout(linkTimer.current);
				setSelectedKey(undefined);
			};
		}, [openTier, refetch]),
	);
	const select = (tierKey: string | undefined) => {
		clearTimeout(linkTimer.current);
		setSelectedKey(tierKey);
	};
	const waitsForVisibility = selectedKey === openTier && !isFetchedAfterMount;

	if (!data) {
		if (isPending)
			return <AchievementShelfSkeleton ref={ref} columnWidth={columnWidth} />;
		if (!isError || !isOwner) return null;
		return (
			<View ref={ref}>
				<Text className="mb-3 text-display-3 text-foreground">
					Achievements
				</Text>
				<ErrorState
					title="Couldn't load your achievements"
					onRetry={() => void refetch()}
				/>
			</View>
		);
	}

	const shelf = achievementShelf(data.items);
	if (shelf.tracks.length === 0) return null;
	const openTrack = shelf.tracks.find(({ cases }) =>
		cases.some(({ tier }) => tier.key === selectedKey),
	);

	return (
		<View ref={ref}>
			<View className="mb-4 flex-row flex-wrap items-baseline justify-between gap-x-3">
				<Text
					accessibilityRole="header"
					className="text-display-3 text-foreground"
				>
					Achievements
				</Text>
				<Text className="text-muted-foreground text-sm">
					{shelf.unlocked} of {shelf.total} unlocked
				</Text>
			</View>
			<View className="flex-row flex-wrap gap-y-6">
				{shelf.tracks.map(({ achievement, cases, unlocked, caption }) => (
					<View key={achievement.key} style={{ width: columnWidth }}>
						<View className="h-[168px] flex-row items-end gap-0.5 border-border-strong border-b-[3px] pr-2 pl-0.5">
							{cases.map((item) => (
								<Spine
									key={item.tier.key}
									item={item}
									isNext={item.index === unlocked}
									onSelect={() => select(item.tier.key)}
								/>
							))}
						</View>
						<View className="px-1 pt-2">
							<Text className="font-semibold text-foreground">
								{achievement.name}
							</Text>
							<Text className="text-muted-foreground text-sm">{caption}</Text>
						</View>
					</View>
				))}
			</View>
			<AchievementSheet
				selected={
					waitsForVisibility
						? undefined
						: openTrack?.cases.find(({ tier }) => tier.key === selectedKey)
				}
				cases={openTrack?.cases ?? []}
				did={did}
				isOwner={shelf.isOwner}
				onSelect={(tierKey) => {
					select(tierKey);
					if (!tierKey) onClose?.();
				}}
			/>
		</View>
	);
}

function Spine({
	item: { achievement, tier, index },
	isNext,
	onSelect,
}: {
	item: AchievementCase;
	isNext: boolean;
	onSelect: () => void;
}) {
	const colors = useThemeColors();
	const shell = useShellColor();
	const { cover, ink } = achievementArtwork(achievement.key, index);
	const color = tier.unlocked ? ink : colors.mutedForeground;
	const filled =
		isNext && !tier.unlocked
			? achievementProgress(achievement, tier).fraction
			: 0;

	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={`${tier.name}, ${tier.unlocked ? "unlocked" : "locked"}`}
			onPress={onSelect}
			style={({ pressed }) => [
				{
					flex: 1,
					maxWidth: 32,
					height: CASE_HEIGHT,
					padding: tier.unlocked ? 3 : 2,
					borderRadius: 5,
					transform: [{ translateY: pressed ? -6 : 0 }],
				},
				tier.unlocked
					? { backgroundColor: shell }
					: { borderWidth: 1, borderColor: colors.borderStrong },
			]}
		>
			<View
				style={{
					flex: 1,
					alignItems: "center",
					overflow: "hidden",
					borderRadius: 2,
					paddingBottom: 6,
					backgroundColor: tier.unlocked ? cover : "transparent",
				}}
			>
				{filled > 0 && (
					<View
						style={{
							position: "absolute",
							right: 0,
							bottom: 0,
							left: 0,
							height: `${filled * 100}%`,
							backgroundColor: cover,
							opacity: 0.3,
						}}
					/>
				)}
				<View
					style={[
						{ width: "100%", height: 13 },
						tier.unlocked
							? { backgroundColor: "rgba(255,255,255,0.3)" }
							: {
									borderBottomWidth: 1,
									borderBottomColor: colors.borderStrong,
								},
					]}
				/>
				{/* React Native has no vertical writing mode, so a wide line is
				    turned a quarter around its own centre. */}
				<View className="flex-1 items-center justify-center">
					<View
						style={{
							position: "absolute",
							width: NAME_LENGTH,
							transform: [{ rotate: "90deg" }],
						}}
					>
						<RNText
							numberOfLines={1}
							maxFontSizeMultiplier={1}
							className={
								tier.unlocked ? "font-sans-semibold" : "font-sans-medium"
							}
							style={{ color, fontSize: 12, lineHeight: 16 }}
						>
							{tier.name}
						</RNText>
					</View>
				</View>
				<View
					style={{
						width: 17,
						height: 17,
						borderWidth: 1,
						borderColor: color,
						borderRadius: 9,
						alignItems: "center",
						justifyContent: "center",
					}}
				>
					<RNText
						maxFontSizeMultiplier={1}
						className="font-sans-semibold"
						style={{ color, fontSize: 10, lineHeight: 13 }}
					>
						{index + 1}
					</RNText>
				</View>
			</View>
		</Pressable>
	);
}

function AchievementShelfSkeleton({
	columnWidth,
	ref,
}: {
	ref?: Ref<ViewInstance>;
	columnWidth: "33.33%" | "50%";
}) {
	return (
		<View ref={ref} accessibilityLabel="Loading achievements">
			<View className="mb-4 h-7 w-40 rounded bg-background-subtle" />
			<View className="flex-row flex-wrap gap-y-6">
				{["a", "b", "c", "d", "e", "f"].map((key) => (
					<View key={key} style={{ width: columnWidth }}>
						<View className="h-[168px] justify-end border-border-strong border-b-[3px] pr-2">
							<View className="h-[162px] w-full rounded bg-background-subtle" />
						</View>
						<View className="mt-3 h-9 w-28 rounded bg-background-subtle" />
					</View>
				))}
			</View>
		</View>
	);
}
