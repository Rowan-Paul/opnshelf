import {
	type Changelog,
	changelogDate,
	RELEASE_PLATFORM_NAMES,
	RELEASE_PLATFORMS,
	releaseAvailabilityLabel,
} from "@opnshelf/api";
import { Link, Stack, useFocusEffect } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Markdown } from "@/components/ui/Markdown";
import { Screen } from "@/components/ui/screen";
import { ErrorState, StaleDataNotice } from "@/components/ui/states";
import { Text } from "@/components/ui/text";
import { useChangelogs } from "@/lib/use-changelogs";
import { useThemeColors } from "@/theme/colors";

function Availability({ entry }: { entry: Changelog }) {
	return (
		<View className="gap-3 rounded-xl border border-border bg-card p-4">
			{RELEASE_PLATFORMS.map((platform) => (
				<View key={platform} className="gap-1">
					<Text className="font-semibold text-foreground text-xs">
						{RELEASE_PLATFORM_NAMES[platform]}
					</Text>
					<Text className="text-muted-foreground text-xs">
						{releaseAvailabilityLabel(entry.platforms[platform])}
					</Text>
				</View>
			))}
		</View>
	);
}
export function ChangelogsScreen({ slug }: { slug?: string }) {
	const colors = useThemeColors();
	const [focused, setFocused] = useState(false);
	useFocusEffect(
		useCallback(() => {
			setFocused(true);
			return () => setFocused(false);
		}, []),
	);
	const notes = useChangelogs({
		history: !slug && focused,
		slug: focused ? slug : undefined,
	});
	const entry = notes.data?.find((item) => item.slug === slug);
	return (
		<>
			<Stack.Screen options={{ title: "Changelogs", headerShown: true }} />
			<Screen topInset={false}>
				<ScrollView
					contentContainerClassName="gap-6 py-6"
					showsVerticalScrollIndicator={false}
				>
					{slug && (
						<View className="gap-3">
							<Text selectable className="text-display-1 text-foreground">
								{entry?.title ??
									(!notes.data ? "Changelogs" : "Changelog not found")}
							</Text>
							{entry && (
								<Text selectable className="text-muted-foreground text-sm">
									{changelogDate(entry.publishedAt)}
								</Text>
							)}
						</View>
					)}
					{notes.isPending && !notes.data && (
						<View accessibilityLabel="Loading changelogs" className="gap-8">
							{[0, 1, 2].map((i) => (
								<View key={i} className="gap-4">
									<View className="h-3 w-28 rounded bg-background-subtle" />
									<View className="h-7 w-3/4 rounded bg-background-subtle" />
									<View className="h-4 w-full rounded bg-background-subtle" />
									<View className="h-4 rounded bg-background-subtle" />
								</View>
							))}
						</View>
					)}
					{notes.isError &&
						(notes.data ? (
							<StaleDataNotice
								message="Couldn’t refresh changelogs. Showing the last loaded version."
								onRetry={() => void notes.refetch()}
							/>
						) : (
							<ErrorState
								title="Couldn’t load changelogs"
								onRetry={() => void notes.refetch()}
							/>
						))}
					{notes.markError && (
						<StaleDataNotice
							message="Couldn’t save your read status."
							onRetry={notes.retryMark}
						/>
					)}
					{slug ? (
						entry ? (
							<View className="gap-6">
								<Availability entry={entry} />
								<Markdown value={entry.markdown} />
								<Link href="/changelogs" dismissTo asChild>
									<Pressable accessibilityRole="link" hitSlop={8}>
										<Text className="text-accent-text text-sm">
											All changelogs
										</Text>
									</Pressable>
								</Link>
							</View>
						) : (
							notes.data && (
								<View className="gap-3">
									<Text className="text-muted-foreground">
										This changelog isn’t available.
									</Text>
									<Link href="/changelogs" dismissTo>
										<Text className="text-accent-text text-sm">
											Browse all changelogs
										</Text>
									</Link>
								</View>
							)
						)
					) : (
						<>
							{notes.data?.length === 0 && (
								<View className="gap-2 rounded-xl border border-border bg-card p-6">
									<Text className="font-display-semibold text-lg">
										The next chapter starts here
									</Text>
									<Text className="text-muted-foreground text-sm">
										Our next changelogs will appear here. Check back for the
										latest improvements.
									</Text>
								</View>
							)}
							{notes.data?.map((note) => (
								<View
									key={note.slug}
									className="gap-2 border-border border-b pb-5"
								>
									<Text className="text-muted-foreground text-xs">
										{changelogDate(note.publishedAt)}
									</Text>
									<Link
										href={{
											pathname: "/changelogs/[slug]",
											params: { slug: note.slug },
										}}
										asChild
									>
										<Pressable
											accessibilityRole="link"
											className="flex-row items-center gap-3"
										>
											<Text className="flex-1 font-display-semibold text-foreground text-lg">
												{note.title}
											</Text>
											<ChevronRight size={20} color={colors.mutedForeground} />
										</Pressable>
									</Link>
									<Text className="text-muted-foreground leading-6">
										{note.summary}
									</Text>
								</View>
							))}
						</>
					)}
				</ScrollView>
			</Screen>
		</>
	);
}
