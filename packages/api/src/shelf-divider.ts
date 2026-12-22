import { epochMs, nowMs } from "./time";
import { Temporal } from "temporal-polyfill";

export function shelfDayLabel(shelfToday?: string) {
	const timeZone = shelfToday ? "UTC" : undefined;
	const weekday = new Intl.DateTimeFormat(undefined, { timeZone, weekday: "long" });
	const fullDate = new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "full" });
	const zone = timeZone ?? Temporal.Now.timeZoneId();
	const calendarDay = (milliseconds: number) =>
		Temporal.Instant.fromEpochMilliseconds(milliseconds)
			.toZonedDateTimeISO(zone)
			.toPlainDate();
	const today = calendarDay(shelfToday ? epochMs(shelfToday) : nowMs());
	const yesterday = today.subtract({ days: 1 });
	return (value: string) => {
		const date = epochMs(value);
		const day = calendarDay(date);
		if (day.equals(today)) return `Today · ${weekday.format(date)}`;
		if (day.equals(yesterday)) return `Yesterday · ${weekday.format(date)}`;
		return fullDate.format(date);
	};
}

export function shelfItemCount(items: readonly { dayCount?: number }[]) {
	const count = items[0]?.dayCount ?? items.length;
	return count === 1 ? "1 item" : `${count} items`;
}
