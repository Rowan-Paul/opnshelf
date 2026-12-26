import { WatchMigrationPdsError } from "../privacy/watch-migration-pds";
import {
	accountDeletionRefusalMessage,
	pdsRefusalStatus,
} from "./account-deletion-refusal";

describe("pdsRefusalStatus", () => {
	it("does not take a session error for a refusal, public or private", () => {
		expect(
			pdsRefusalStatus({ status: 400, error: "ExpiredToken" }),
		).toBeUndefined();
		expect(
			pdsRefusalStatus(new WatchMigrationPdsError("ExpiredToken", 400)),
		).toBeUndefined();
		expect(pdsRefusalStatus(new WatchMigrationPdsError("Forbidden", 403))).toBe(
			403,
		);
	});
});

describe("accountDeletionRefusalMessage", () => {
	const message = (refused: string[]) =>
		accountDeletionRefusalMessage({
			deletePdsData: true,
			totalRecords: 0,
			deletedRecords: 0,
			refused,
		});

	it("counts the retired Settings record as exactly one", () => {
		expect(message(["xyz.opnshelf.settings/self"])).toContain(
			"refused to delete 1 record,",
		);
	});

	it("leaves the count open when a whole Space was refused", () => {
		expect(message(["xyz.opnshelf.notes/self"])).toContain(
			"refused to delete at least 1 record,",
		);
	});
});
