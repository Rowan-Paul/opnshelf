import { Temporal } from "temporal-polyfill";

function releaseDay(releaseDate: string): Temporal.PlainDate | undefined {
	try {
		return Temporal.PlainDate.from(releaseDate.slice(0, 10));
	} catch {
		return undefined;
	}
}

export function formatReleaseDay(releaseDate: string, locale?: string): string {
	return (
		releaseDay(releaseDate)?.toLocaleString(locale, {
			month: "short",
			day: "numeric",
		}) ?? ""
	);
}

export function formatRelativeReleaseDay(
	releaseDate: string,
	today: Temporal.PlainDate = Temporal.Now.plainDateISO(),
): string | undefined {
	const days = releaseDay(releaseDate)?.since(today).days;
	if (days === undefined || days < 0) return undefined;
	if (days === 0) return "Today";
	if (days === 1) return "Tomorrow";
	if (days < 7) return `in ${days} days`;
	const weeks = Math.ceil(days / 7);
	return weeks === 1 ? "in 1 week" : `in ${weeks} weeks`;
}
