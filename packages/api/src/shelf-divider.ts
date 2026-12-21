export function shelfDayLabel(shelfToday?: string) {
	const timeZone = shelfToday ? "UTC" : undefined;
	const weekday = new Intl.DateTimeFormat(undefined, { timeZone, weekday: "long" });
	const fullDate = new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: "full" });
	const calendarDay = (date: Date) => shelfToday ? date.getTime() : Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
	const today = calendarDay(shelfToday ? new Date(shelfToday) : new Date());
	return (value: string) => {
		const date = new Date(value);
		const elapsed = today - calendarDay(date);
		if (elapsed === 0) return `Today · ${weekday.format(date)}`;
		if (elapsed === 86_400_000) return `Yesterday · ${weekday.format(date)}`;
		return fullDate.format(date);
	};
}

export function shelfItemCount(items: readonly { dayCount?: number }[]) {
	const count = items[0]?.dayCount ?? items.length;
	return count === 1 ? "1 item" : `${count} items`;
}
