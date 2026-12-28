import {
	achievementPath,
	achievementsControllerGetAchievementsOptions,
	achievementsPath,
	currentAchievements,
	recentAchievements,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { type Href, Link, useFocusEffect } from "expo-router";
import { type ReactNode, useCallback } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { SectionHeader } from "@/components/home/SectionHeader";
import { ErrorState } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { AchievementDisc } from "./AchievementDisc";

const ITEM_W = 260;

/**
 * The newest unlocks on a profile, linking to the Achievements screen. Other
 * people see no section when there are none or they cannot be loaded.
 */
export function RecentAchievements({
	handle,
	isOwner,
}: {
	handle: string;
	isOwner: boolean;
}) {
	const { data, isPending, isError, refetch } = useQuery(
		achievementsControllerGetAchievementsOptions({ path: { handle } }),
	);
	useFocusEffect(
		useCallback(() => {
			// The owner may have made the Shelf Private since it was cached.
			void refetch({ cancelRefetch: false });
		}, [refetch]),
	);
	// After a failed refresh, someone else's cached unlocks may be hidden by now.
	const items = currentAchievements({ data, isError });
	const recent = recentAchievements(items ?? []);
	if (!isPending && recent.length === 0 && !isOwner) return null;

	let content: ReactNode;
	if (isPending) {
		content = (
			<View
				accessibilityLabel="Loading achievements"
				className="flex-row gap-3 overflow-hidden"
			>
				{["a", "b", "c", "d"].map((key) => (
					<View
						key={key}
						style={{ width: ITEM_W }}
						className="h-[114px] shrink-0 rounded-xl bg-background-subtle"
					/>
				))}
			</View>
		);
	} else if (!items) {
		content = (
			<ErrorState
				title="Couldn't load your achievements"
				onRetry={() => void refetch()}
			/>
		);
	} else if (recent.length === 0) {
		content = (
			<View className="items-center rounded-xl border border-border bg-card p-6">
				<Text className="text-muted-foreground text-sm">
					No achievements unlocked yet.
				</Text>
			</View>
		);
	} else {
		content = (
			<ScrollView horizontal showsHorizontalScrollIndicator={false}>
				<View className="flex-row gap-3">
					{recent.map(({ achievement, tier, index }) => (
						<Link
							key={tier.key}
							href={achievementPath(handle, tier.key) as Href}
							asChild
						>
							<Pressable
								accessibilityRole="link"
								accessibilityLabel={`${tier.name}. ${tier.summary}`}
								style={{ width: ITEM_W }}
								className="flex-row items-center gap-3 rounded-xl border border-border bg-card p-3 active:opacity-80"
							>
								<AchievementDisc
									small
									still
									achievement={achievement.key}
									achievementName={achievement.name}
									name={tier.name}
									tierIndex={index}
								/>
								<View className="min-w-0 flex-1">
									<Text className="font-semibold text-foreground">
										{tier.name}
									</Text>
									<Text className="text-muted-foreground text-sm">
										{tier.summary}
									</Text>
								</View>
							</Pressable>
						</Link>
					))}
				</View>
			</ScrollView>
		);
	}

	return (
		<View>
			<SectionHeader
				title="Recent Achievements"
				href={achievementsPath(handle) as Href}
			/>
			{content}
		</View>
	);
}
