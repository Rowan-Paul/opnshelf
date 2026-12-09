import {
	LETTERBOXD_DEFAULT_OPTIONS,
	type LetterboxdTransferDto,
	type LetterboxdTransferRecordsDto,
	letterboxdCanRetry,
	letterboxdPendingCount,
	letterboxdRecordLine,
	letterboxdTransferProgress,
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

it("says what a record type will do before the transfer runs", () => {
	expect(
		letterboxdRecordLine(
			records("ratings", {
				pending: 1200,
				existing: 3,
				conflict: 1,
				unresolved: 2,
			}),
			false,
		),
	).toBe(
		"1,200 to transfer · 3 already on Opnshelf · 1 Opnshelf Rating kept · 2 without a match",
	);
});

it("says what happened afterwards, including what is still waiting", () => {
	expect(
		letterboxdRecordLine(
			records("watches", { transferred: 8, pending: 2, failed: 1 }),
			true,
		),
	).toBe("8 transferred · 2 waiting · 1 failed");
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

it("measures matching by films and transferring by written rows", () => {
	expect(
		letterboxdTransferProgress(
			transfer({ status: "matching", matched: 4, titles: 10 }),
		),
	).toEqual({ done: 4, total: 10 });
	expect(
		letterboxdTransferProgress(
			transfer({
				status: "transferring",
				records: [
					records("watches", {
						transferred: 3,
						failed: 1,
						pending: 6,
						existing: 20,
					}),
				],
			}),
		),
	).toEqual({ done: 4, total: 10 });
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
