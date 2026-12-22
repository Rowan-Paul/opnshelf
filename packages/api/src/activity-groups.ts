import { epochMs, nowMs } from "./time";
import { Temporal } from "temporal-polyfill";
import type { FollowedActivityItemDto } from "./generated/types.gen";

export type ActivityGroup = {
	id: string;
	day: string;
	label: string;
	items: FollowedActivityItemDto[];
};

/** Group all loaded pages together so bundles spanning pages merge on append. */
export function groupActivities(
	activities: FollowedActivityItemDto[],
	timeZone?: string,
	now = nowMs(),
): ActivityGroup[] {
	const zone = timeZone ?? Temporal.Now.timeZoneId();
	const dayOf = (milliseconds: number) =>
		Temporal.Instant.fromEpochMilliseconds(milliseconds)
			.toZonedDateTimeISO(zone)
			.toPlainDate();
	const labelFormat = new Intl.DateTimeFormat("en-US", {
		timeZone,
		month: "long",
		day: "numeric",
		year: "numeric",
	});
	const today = dayOf(now);
	const todayKey = today.toString();
	const yesterdayKey = today.subtract({ days: 1 }).toString();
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
		const date = epochMs(activity.activityAt);
		const day = dayOf(date).toString();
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
				label:
					day === todayKey
						? "Today"
						: day === yesterdayKey
							? "Yesterday"
							: labelFormat.format(date),
				items: [activity],
			});
	}
	return [...groups.values()];
}
