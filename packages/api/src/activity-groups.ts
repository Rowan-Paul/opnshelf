import { epochMs, nowMs } from "./time";
import { Temporal } from "temporal-polyfill";
import type { FollowedActivityItemDto } from "./generated/types.gen";

export type ActivityGroup = {
	id: string;
	day: string;
	label: string;
	items: FollowedActivityItemDto[];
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
	return [...groups.values()];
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
