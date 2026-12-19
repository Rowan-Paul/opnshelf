import { type SyncStatusDto, traktHistoryProgress } from "@opnshelf/api";
import { Text, View } from "react-native";

export function TraktHistoryProgress({
	status,
	checkedAt,
}: {
	status: SyncStatusDto;
	checkedAt?: number;
}) {
	const progress = traktHistoryProgress(status, checkedAt);
	if (!progress) return null;
	const { percentage, elapsed } = progress;
	return (
		<View className="gap-2 rounded-xl border border-border bg-background-subtle p-4">
			<View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<Text
					accessibilityRole="header"
					className="font-semibold text-foreground text-sm"
				>
					{progress.heading}
				</Text>
				{elapsed && (
					<Text className="text-muted-foreground text-sm">{elapsed}</Text>
				)}
			</View>
			<Text className="text-muted-foreground text-sm">{progress.detail}</Text>
			{percentage !== undefined && (
				<View className="gap-1">
					<Text className="text-muted-foreground text-xs">
						{`${percentage}% of known backlog processed`}
					</Text>
					<View
						accessible
						accessibilityRole="progressbar"
						accessibilityLabel="Estimated Trakt import progress"
						accessibilityValue={{ min: 0, max: 100, now: percentage }}
						className="h-2 overflow-hidden rounded-full bg-border"
					>
						<View
							className="h-full rounded-full bg-muted-foreground"
							style={{ width: `${percentage}%` }}
						/>
					</View>
				</View>
			)}
			{(progress.remaining || progress.review) && (
				<Text className="font-medium text-foreground text-sm">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</Text>
			)}
		</View>
	);
}
