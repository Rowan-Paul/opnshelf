import { epochMs, nowMs } from "./time";
import { Temporal } from "temporal-polyfill";
import type { FollowedActivityItemDto } from "./generated/types.gen";

export type ActivityGroup = {
	id: string;
	day: string;
	label: string;
	items: FollowedActivityItemDto[];
	review?: FollowedActivityItemDto;
};

export type ActivityDay = {
	day: string;
	label: string;
	groups: ActivityGroup[];
};

export function activityDayLabel(
	timeZone?: string,
	now = nowMs(),
	style: "long" | "short" = "long",
) {
	const zone = timeZone ?? Temporal.Now.timeZoneId();
	const dayOf = (milliseconds: number) =>
		Temporal.Instant.fromEpochMilliseconds(milliseconds)
			.toZonedDateTimeISO(zone)
			.toPlainDate();
	const options: Intl.DateTimeFormatOptions = {
		timeZone: zone,
		weekday: style,
		month: style,
		day: "numeric",
	};
	const sameYear = new Intl.DateTimeFormat("en-US", options);
	const otherYear = new Intl.DateTimeFormat("en-US", {
		...options,
		year: "numeric",
	});
	const today = dayOf(now);
	const yesterday = today.subtract({ days: 1 });
	return (value: string) => {
		const milliseconds = epochMs(value);
		const date = dayOf(milliseconds);
		const label = date.equals(today)
			? "Today"
			: date.equals(yesterday)
				? "Yesterday"
				: (date.year === today.year ? sameYear : otherYear).format(
						milliseconds,
					);
		return { day: date.toString(), label };
	};
}

export function latestActivityAt(
	activity: FollowedActivityItemDto,
	review?: FollowedActivityItemDto,
): string {
	return review && review.activityAt > activity.activityAt
		? review.activityAt
		: activity.activityAt;
}

/** Group all loaded pages together so bundles spanning pages merge on append. */
export function groupActivities(
	activities: FollowedActivityItemDto[],
	timeZone?: string,
	now = nowMs(),
): ActivityGroup[] {
	const dayLabel = activityDayLabel(timeZone, now);
	const groups = new Map<string, ActivityGroup>();
	const seen = new Set<string>();
	for (const activity of activities
		.flatMap((activity) => activity.episodeWatches ?? [activity])
		.sort(
			(a, b) =>
				b.activityAt.localeCompare(a.activityAt) || b.id.localeCompare(a.id),
		)) {
		if (seen.has(activity.id)) continue;
		seen.add(activity.id);
		const { day, label } = dayLabel(activity.activityAt);
		const id =
			activity.type === "episode" && activity.showId
				? JSON.stringify([activity.actor.did, activity.showId, day])
				: activity.id;
		const existing = groups.get(id);
		if (existing) existing.items.push(activity);
		else
			groups.set(id, {
				id,
				day,
				label,
				items: [activity],
			});
	}
	return mergeReviews([...groups.values()]);
}

function mergeReviews(groups: ActivityGroup[]): ActivityGroup[] {
	const merged: ActivityGroup[] = [];
	const unpaired = new Map<string, ActivityGroup[]>();
	for (const group of groups) {
		const [item] = group.items;
		const isReview = item.type === "review";
		const media = item.movieId
			? ["movie", item.movieId]
			: item.showId && item.seasonNumber != null && item.episodeNumber != null
				? ["episode", item.showId, item.seasonNumber, item.episodeNumber]
				: undefined;
		if (!media || group.items.length > 1) {
			merged.push(group);
			continue;
		}
		const key = (review: boolean) =>
			JSON.stringify([review, item.actor.did, group.day, ...media]);
		const other = unpaired.get(key(!isReview))?.pop();
		if (!other) {
			const waiting = unpaired.get(key(isReview));
			if (waiting) waiting.push(group);
			else unpaired.set(key(isReview), [group]);
			merged.push(group);
			continue;
		}
		other.review = isReview ? item : other.items[0];
		if (!isReview) other.items = group.items;
	}
	return merged;
}

export function groupActivitiesByDay(
	...args: Parameters<typeof groupActivities>
): ActivityDay[] {
	const days: ActivityDay[] = [];
	for (const group of groupActivities(...args)) {
		const current = days.at(-1);
		if (current?.day === group.day) current.groups.push(group);
		else days.push({ day: group.day, label: group.label, groups: [group] });
	}
	return days;
}
