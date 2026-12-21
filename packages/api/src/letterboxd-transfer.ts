import type {
	LetterboxdTransferDto,
	LetterboxdTransferOptionsDto,
	LetterboxdTransferRecordsDto,
} from "./generated/types.gen";
import { formatInstant } from "./time";

export type LetterboxdRecordType = LetterboxdTransferRecordsDto["type"];

export const LETTERBOXD_TRANSFER_KEY = ["letterboxd-transfer"] as const;

export const LETTERBOXD_RECORDS: {
	value: LetterboxdRecordType;
	label: string;
	detail: string;
}[] = [
	{
		value: "watches",
		label: "Watches",
		detail:
			"One Watch per diary entry on its date. Films you only marked watched get one Watch with No date.",
	},
	{
		value: "ratings",
		label: "Ratings",
		detail: "Your current star Rating for each film.",
	},
	{
		value: "reviews",
		label: "Reviews",
		detail: "Titled after the film and dated as on Letterboxd.",
	},
	{
		value: "watchlist",
		label: "Watchlist",
		detail: "Added to your Opnshelf watchlist.",
	},
	{
		value: "lists",
		label: "Lists",
		detail:
			"Created as Lists, or added to a List of yours with the same name.",
	},
];

export const LETTERBOXD_DEFAULT_OPTIONS: LetterboxdTransferOptionsDto = {
	watches: true,
	ratings: true,
	reviews: true,
	watchlist: true,
	lists: true,
	includeDeleted: false,
	reviewSpoilers: false,
};

export const LETTERBOXD_TRANSFER_SUMMARY =
	"Bring your Watches, Ratings, Reviews, watchlist and Lists over once from an account export.";

export const LETTERBOXD_PUBLICATION_COPY =
	"Records are written to your AT Protocol repository. Ratings and Reviews are public; Watches and Lists follow your Privacy settings. No Bluesky Cross-post or Blog Mirror is created.";

export const LETTERBOXD_EXPORT_STEPS = [
	"On Letterboxd, open Settings → Data and choose Export your data.",
	"Upload the ZIP here. Opnshelf reads it and shows what would change.",
	"Choose what to transfer and confirm. Nothing is written before that.",
];

const count = (value: number, one: string, many = `${one}s`) =>
	`${value.toLocaleString("en")} ${value === 1 ? one : many}`;

export function letterboxdRecordLine(
	records: LetterboxdTransferRecordsDto,
	finished: boolean,
): string {
	const parts = [
		finished
			? records.transferred > 0 &&
				`${records.transferred.toLocaleString("en")} transferred`
			: `${records.pending.toLocaleString("en")} to transfer`,
		finished &&
			records.pending > 0 &&
			`${records.pending.toLocaleString("en")} waiting`,
		records.existing > 0 &&
			`${records.existing.toLocaleString("en")} already on Opnshelf`,
		records.conflict > 0 &&
			`${count(records.conflict, "Opnshelf Rating")} kept`,
		records.unresolved > 0 &&
			`${records.unresolved.toLocaleString("en")} without a match`,
		records.failed > 0 && `${records.failed.toLocaleString("en")} failed`,
	].filter((part): part is string => Boolean(part));
	return parts.length ? parts.join(" · ") : "Nothing to transfer";
}

export function letterboxdRecordTotal(
	records: LetterboxdTransferRecordsDto,
): number {
	return (
		records.pending +
		records.transferred +
		records.existing +
		records.conflict +
		records.unresolved +
		records.failed
	);
}

export function letterboxdTransferProgress(transfer: LetterboxdTransferDto) {
	if (transfer.status === "matching")
		return { done: transfer.matched, total: transfer.titles };
	let done = 0;
	let total = 0;
	for (const records of transfer.records) {
		done += records.transferred + records.failed;
		total += records.transferred + records.failed + records.pending;
	}
	return { done, total };
}

export function letterboxdPendingCount(
	transfer: LetterboxdTransferDto,
	options: LetterboxdTransferOptionsDto,
): number {
	return transfer.records.reduce(
		(sum, records) => sum + (options[records.type] ? records.pending : 0),
		0,
	);
}

export function letterboxdCanRetry(transfer: LetterboxdTransferDto): boolean {
	return (
		transfer.status === "completed" &&
		transfer.records.some(
			(records) =>
				options(transfer)[records.type] &&
				(records.failed > 0 || records.unresolved > 0),
		)
	);
}

function options(transfer: LetterboxdTransferDto) {
	return transfer.options ?? LETTERBOXD_DEFAULT_OPTIONS;
}

export function letterboxdStars(rating: number): string {
	return `${rating / 2} ★`;
}

export function letterboxdWaitingCopy(transfer: LetterboxdTransferDto) {
	if (!transfer.waiting) return null;
	const at = transfer.resumesAt
		? formatInstant(transfer.resumesAt, [], {
				hour: "2-digit",
				minute: "2-digit",
			})
		: null;
	return at ? `${transfer.waiting} Resumes around ${at}.` : transfer.waiting;
}
