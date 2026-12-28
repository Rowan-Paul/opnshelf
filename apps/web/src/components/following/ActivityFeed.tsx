import {
	type FollowedActivityItemDto,
	groupActivitiesByDay,
	type WatchingCheckInDto,
} from "@opnshelf/api";
import { Link } from "@tanstack/react-router";
import { Activity, UserPlus } from "lucide-react";
import { ActivityCardsSkeleton } from "#/components/skeletons";
import { WatchingActivity } from "#/components/WatchingActivity";
import { useNow } from "#/hooks/useNow";
import { ActivityCard } from "./ActivityCard";

interface ActivityFeedProps {
	activities: FollowedActivityItemDto[];
	watching?: WatchingCheckInDto[];
	isLoading: boolean;
	error: Error | null;
	userTimezone?: string;
	userTimeFormat?: "12h" | "24h";
	activeCircleId?: string;
	onShowAllActivity?: () => void;
	hasNextPage?: boolean;
	isFetchingNextPage?: boolean;
	onLoadMore?: () => void;
	onRetry?: () => void;
}

export function ActivityFeed({
	activities,
	watching,
	isLoading,
	error,
	userTimezone,
	userTimeFormat,
	activeCircleId,
	onShowAllActivity,
	hasNextPage,
	isFetchingNextPage,
	onLoadMore,
	onRetry,
}: ActivityFeedProps) {
	// Headings and card times must agree on the day, so they share one zone.
	const timezone = userTimezone ?? "UTC";
	const now = useNow();

	// Check-ins come from their own request. They show above the feed's
	// loading and error states instead of standing in for them.
	if (isLoading && activities.length === 0) {
		return (
			<div className="space-y-3">
				<WatchingActivity items={watching} following />
				<ActivityCardsSkeleton rows={3} />
			</div>
		);
	}

	if (error && activities.length === 0) {
		return (
			<div className="flex flex-col items-center justify-center py-12 text-(--foreground-muted)">
				<div className="w-full">
					<WatchingActivity items={watching} following />
				</div>
				<Activity className="mb-4 size-12 opacity-50" />
				<p>Couldn&apos;t load activity.</p>
				<button
					type="button"
					className="btn btn-secondary mt-4"
					onClick={onRetry}
				>
					Retry
				</button>
			</div>
		);
	}

	if (activities.length === 0 && !watching?.length) {
		if (activeCircleId) {
			return (
				<div className="flex flex-col items-center justify-center py-12 text-center text-(--foreground-muted)">
					<Activity className="mb-4 size-12 opacity-50" />
					<p className="mb-2 font-medium text-lg">
						No activity from this Circle
					</p>
					<p className="text-sm">
						Try another Circle or add people to this one.
					</p>
					<div className="mt-4 flex flex-wrap justify-center gap-2">
						<Link
							to="/social/circles/$circleId"
							params={{ circleId: activeCircleId }}
							search={{ circleId: activeCircleId }}
							className="btn btn-secondary"
						>
							Manage Circle
						</Link>
						<button
							type="button"
							className="btn btn-primary"
							onClick={onShowAllActivity}
						>
							Show all activity
						</button>
					</div>
				</div>
			);
		}

		return (
			<div className="flex flex-col items-center justify-center py-12 text-(--foreground-muted)">
				<Activity className="mb-4 size-12 opacity-50" />
				<p className="mb-2 font-medium text-lg">No activity yet</p>
				<p className="text-sm">
					Follow people to see what they&apos;re watching.
				</p>
				<Link to="/social/find" className="btn btn-primary mt-4">
					<UserPlus className="mr-2 size-4" />
					Find people to follow
				</Link>
			</div>
		);
	}

	return (
		<div className="space-y-3">
			<WatchingActivity items={watching} following />
			{groupActivitiesByDay(activities, timezone, now).map((day) => (
				<section key={day.day} aria-label={day.label} className="space-y-3">
					{/* Sticks under the site header (h-16). Above the cards' z-10
					    links, below the header's z-50. */}
					<h2 className="sticky top-16 z-20 mb-0 bg-(--background) py-2 font-semibold text-(--foreground-muted) text-sm">
						{day.label}
					</h2>
					{day.groups.map((group) => (
						<ActivityCard
							key={group.id}
							activity={group.items[0]}
							episodes={group.items}
							review={group.review}
							userTimezone={timezone}
							userTimeFormat={userTimeFormat}
						/>
					))}
				</section>
			))}
			{hasNextPage && (
				<div className="flex justify-center pt-2">
					<button
						type="button"
						className="btn btn-secondary"
						onClick={onLoadMore}
						disabled={isFetchingNextPage}
					>
						{isFetchingNextPage ? "Loading more…" : "Load more activity"}
					</button>
				</div>
			)}
		</div>
	);
}
