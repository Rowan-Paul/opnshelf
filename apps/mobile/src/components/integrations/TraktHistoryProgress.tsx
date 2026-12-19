import { type SyncStatusDto, traktHistoryProgress } from "@opnshelf/api";
import { Text, View } from "react-native";

export function TraktHistoryProgress({ status }: { status: SyncStatusDto }) {
	const progress = traktHistoryProgress(status);
	if (!progress) return null;
	return (
		<View className="gap-2 rounded-xl border border-border bg-background-subtle p-4">
			<View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<Text
					accessibilityRole="header"
					className="font-semibold text-foreground text-sm"
				>
					{progress.heading}
				</Text>
				{progress.percent !== undefined && (
					<Text className="font-medium text-foreground text-sm">
						{progress.percent}%
					</Text>
				)}
			</View>
			{progress.percent !== undefined && (
				<View
					accessibilityLabel="Trakt catch-up progress"
					accessibilityRole="progressbar"
					accessibilityValue={{ min: 0, max: 100, now: progress.percent }}
					className="h-2 overflow-hidden rounded-full bg-border"
				>
					<View
						className="h-full rounded-full bg-accent"
						style={{ width: `${progress.percent}%` }}
					/>
				</View>
			)}
			<Text className="text-muted-foreground text-sm">{progress.detail}</Text>
			{(progress.remaining || progress.review) && (
				<Text className="font-medium text-foreground text-sm">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</Text>
			)}
		</View>
	);
}
