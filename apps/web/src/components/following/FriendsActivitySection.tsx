import {
	type FollowedActivityItemDto,
	groupActivities,
	type WatchingCheckInDto,
} from "@opnshelf/api";
import { epochMs } from "@opnshelf/api/time";
import { Link } from "@tanstack/react-router";
import { MessageCircle, Users } from "lucide-react";
import { WatchingActivity } from "#/components/WatchingActivity";
import { useNow } from "#/hooks/useNow";
import { MiniActivityCard } from "./MiniActivityCard";

const MAX_AGE_DAYS = 30;
export const PREVIEW_COUNT = 6;

interface FriendsActivitySectionProps {
	items: FollowedActivityItemDto[];
	/** Active check-ins of followed Users, shown above the recent activity. */
	watching?: WatchingCheckInDto[];
	isLoading: boolean;
	userTimezone?: string;
	userTimeFormat?: "12h" | "24h";
}

export function FriendsActivitySection({
	items,
	watching,
	isLoading,
	userTimezone,
	userTimeFormat,
}: FriendsActivitySectionProps) {
	const now = useNow();
	const cutoff = now - MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
	const recentGroups = groupActivities(
		items.filter((item) => epochMs(item.activityAt) >= cutoff),
		userTimezone,
		now,
	).slice(0, PREVIEW_COUNT);

	return (
		<section>
			<div className="mb-3 flex items-center justify-between">
				<h2 className="text-display-3">Social</h2>
				<Link
					to="/social"
					className="flex items-center gap-1 font-medium text-(--accent-text) text-sm hover:text-(--accent-text-hover)"
				>
					View all
				</Link>
			</div>

			<WatchingActivity items={watching} following />
			{isLoading ? (
				<div className="card p-4">
					<div className="space-y-3">
						{[1, 2, 3].map((i) => (
							<div key={i} className="flex animate-pulse items-start gap-3">
								<div className="h-16 w-11 shrink-0 rounded-md bg-(--background-subtle)" />
								<div className="flex-1 space-y-2 pt-1">
									<div className="h-4 w-1/2 rounded bg-(--background-subtle)" />
									<div className="h-3 w-1/3 rounded bg-(--background-subtle)" />
								</div>
							</div>
						))}
					</div>
				</div>
			) : recentGroups.length > 0 ? (
				<div className="card divide-y divide-(--border)">
					{recentGroups.map((group) => (
						<MiniActivityCard
							key={group.id}
							activity={group.items[0]}
							episodes={group.items}
							review={group.review}
							now={now}
							userTimezone={userTimezone}
							userTimeFormat={userTimeFormat}
						/>
					))}
				</div>
			) : watching?.length ? null : (
				<div className="card p-6 text-center">
					<MessageCircle className="mx-auto mb-3 size-8 text-(--foreground-muted)" />
					<p className="text-(--foreground-muted)">
						Activity from people you follow will appear here.
					</p>
					<Link to="/social/find" className="btn btn-primary mt-4 inline-flex">
						<Users className="mr-2 size-4" />
						Find people to follow
					</Link>
				</div>
			)}
		</section>
	);
}
