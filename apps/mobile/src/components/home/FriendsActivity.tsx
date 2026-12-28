import {
	groupActivities,
	socialControllerGetFeedOptions,
	usersControllerGetMySettingsOptions,
} from "@opnshelf/api";
import { epochMs } from "@opnshelf/api/time";
import { useQuery } from "@tanstack/react-query";
import { MessageCircle, Users } from "lucide-react-native";
import { View } from "react-native";
import { SectionHeader } from "@/components/home/SectionHeader";
import { ActivityRow } from "@/components/social/ActivityRow";
import {
	useFollowingWatchingActivity,
	WatchingActivity,
} from "@/components/social/WatchingActivity";
import { EmptyState } from "@/components/ui/states";
import { useNow } from "@/lib/use-now";

const MAX_AGE_DAYS = 30;
const PREVIEW_COUNT = 5;
const SKELETON_ROWS = 3;

/**
 * Loading placeholder mirroring the loaded card: a single bordered container
 * with divider-separated rows (like `ActivityRow`'s poster + text-line
 * layout), rather than the shared `UserRowsSkeleton` (separately bordered
 * cards) which doesn't match this widget's single-card shape.
 */
function FriendsActivitySkeleton() {
	return (
		<View className="overflow-hidden rounded-xl border border-border bg-card">
			{Array.from({ length: SKELETON_ROWS }, (_, i) => i).map((i) => (
				<View
					key={i}
					className={`flex-row items-start gap-3 p-4 ${i === SKELETON_ROWS - 1 ? "" : "border-border border-b"}`}
				>
					<View className="h-16 w-11 rounded-md bg-background-subtle" />
					<View className="flex-1 gap-2 pt-1">
						<View className="h-3 w-3/4 rounded bg-background-subtle" />
						<View className="h-2.5 w-1/3 rounded bg-background-subtle" />
					</View>
				</View>
			))}
		</View>
	);
}

/**
 * Friends Activity feed for the home dashboard (issue #144). Mirrors the web
 * dashboard `FriendsActivitySection`: friends' recent watches and reviews,
 * filtered to the last 30 days, each tappable to the media detail and to the
 * actor's profile. Reads from the same shared `socialControllerGetFeed`
 * procedure the web dashboard uses so the two surfaces stay in sync.
 *
 * Rendered inside the dashboard ScrollView, so it shows a fixed preview slice
 * rather than owning its own scrolling list; "View all" links to the Social
 * tab.
 */
export function FriendsActivity() {
	const { data: settings } = useQuery(usersControllerGetMySettingsOptions());
	const { data, isLoading } = useQuery({
		...socialControllerGetFeedOptions({
			// Twice the rows shown, so a Review finds a Watch just past the last one.
			query: { groupEpisodes: "day", pageSize: PREVIEW_COUNT * 2 },
		}),
	});

	const watching = useFollowingWatchingActivity({});

	const now = useNow();
	const cutoff = now - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
	const recentGroups = groupActivities(
		(data?.items ?? []).filter((item) => epochMs(item.activityAt) >= cutoff),
		settings?.timezone,
		now,
	).slice(0, PREVIEW_COUNT);

	return (
		<View>
			<SectionHeader title="Social" href="/social" />
			<WatchingActivity items={watching} following className="" />
			{isLoading ? (
				<FriendsActivitySkeleton />
			) : recentGroups.length === 0 ? (
				watching.length > 0 ? null : (
					<EmptyState
						variant="card"
						icon={MessageCircle}
						message="Activity from people you follow will appear here."
						action={{
							label: "Find people to follow",
							href: "/social/find",
							icon: Users,
						}}
					/>
				)
			) : (
				<View className="overflow-hidden rounded-xl border border-border bg-card">
					{recentGroups.map((group, index) => (
						<ActivityRow
							key={group.id}
							activity={group.items[0]}
							episodes={group.items}
							review={group.review}
							now={now}
							userTimezone={settings?.timezone}
							userTimeFormat={settings?.timeFormat}
							containerClassName={`flex-row items-start gap-3 p-4 ${index === recentGroups.length - 1 ? "" : "border-border border-b"}`}
						/>
					))}
				</View>
			)}
		</View>
	);
}
