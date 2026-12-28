import {
	LETTERBOXD_DEFAULT_OPTIONS,
	type LetterboxdTransferDto,
	type LetterboxdTransferRecordsDto,
	letterboxdCanRetry,
	letterboxdPendingCount,
} from "@opnshelf/api";
import { expect, it } from "vitest";

const records = (
	type: LetterboxdTransferRecordsDto["type"],
	counts: Partial<LetterboxdTransferRecordsDto> = {},
): LetterboxdTransferRecordsDto => ({
	type,
	pending: 0,
	transferred: 0,
	existing: 0,
	conflict: 0,
	unresolved: 0,
	failed: 0,
	excluded: 0,
	...counts,
});
const transfer = (
	overrides: Partial<LetterboxdTransferDto>,
): LetterboxdTransferDto => ({
	status: "ready",
	matched: 0,
	titles: 0,
	unresolvedTitles: 0,
	deleted: 0,
	files: [],
	records: [],
	...overrides,
});

it("counts only the selected record types towards the confirmation", () => {
	const ready = transfer({
		records: [
			records("watches", { pending: 9 }),
			records("reviews", { pending: 4 }),
		],
	});
	expect(
		letterboxdPendingCount(ready, {
			...LETTERBOXD_DEFAULT_OPTIONS,
			reviews: false,
		}),
	).toBe(9);
});

it("offers a retry only when a selected type has something left", () => {
	const finished = (reviews: boolean) =>
		transfer({
			status: "completed",
			options: { ...LETTERBOXD_DEFAULT_OPTIONS, reviews },
			records: [records("reviews", { unresolved: 1 })],
		});
	expect(letterboxdCanRetry(finished(true))).toBe(true);
	expect(letterboxdCanRetry(finished(false))).toBe(false);
});
