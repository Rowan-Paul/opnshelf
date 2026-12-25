import { View } from "react-native";
import { Text } from "@/components/ui/text";
import { env } from "@/lib/env";

/** Staging's Tab only follows Opnshelf's own PDS (ADR 0021). */
export function isStaging() {
	return env.siteUrl === "https://staging.opnshelf.xyz";
}

export function StagingNotice() {
	return (
		<View className="rounded-lg border border-border bg-muted p-4">
			<Text className="font-semibold text-foreground">
				This is Staging, for testing Opnshelf
			</Text>
			<Text className="mt-1 text-muted-foreground text-sm">
				Use an {env.pdsHandleDomain} account. Other accounts may miss updates
				here. Changes are real, and anything public is visible outside Staging.
			</Text>
		</View>
	);
}
