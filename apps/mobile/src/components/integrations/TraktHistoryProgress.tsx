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
			</View>
			<Text className="text-muted-foreground text-sm">{progress.detail}</Text>
			{(progress.remaining || progress.review) && (
				<Text className="font-medium text-foreground text-sm">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</Text>
			)}
		</View>
	);
}
