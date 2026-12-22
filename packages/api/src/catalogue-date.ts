import { formatInstant, plainDate } from "./time";
export function formatCatalogueDate(
	date: string | null | undefined,
	locale?: string,
	month: "long" | "short" = "long",
): string | undefined {
	const day = date ? plainDate(date) : undefined;
	if (!day) return undefined;

	return formatInstant(day.toString(), locale, {
		day: "numeric",
		month,
		year: "numeric",
		timeZone: "UTC",
	});
}
