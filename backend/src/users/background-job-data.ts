import type { BackgroundJob } from "../generated/client";
import type { AccountDeletionJobDto } from "./dto/user-settings.dto";

export const ACCOUNT_DELETION_JOB_TYPE = "account_deletion" as const;
export type BackgroundJobType = typeof ACCOUNT_DELETION_JOB_TYPE;

export type AccountDeletionJobData = {
	deletePdsData: boolean;
	totalRecords: number;
	deletedRecords: number;
	currentStep?: string;
	// Dynamic PDS-listed steps whose counts have already
	// been folded into totalRecords. Tracked so a resumed run doesn't double-add.
	countedDynamicSteps?: string[];
	// Accumulated deletedRecords value at the start of the current worker tick.
	// Each bounded tick adds its successfully handled records to this baseline.
	stepBaseline?: number;
	// Records the PDS refused to delete, as `<collection>/<rkey>`; private ones
	// as `<space type>/<space key>[/<collection>/<rkey>]`. Skipped for the rest of
	// the job, never counted as deleted, and reported when the job fails.
	refused?: string[];
	// Steps given up after too many refusals in a row. Records can remain there
	// that were never tried.
	stoppedSteps?: string[];
	// Times the job went back for records that appeared behind it.
	extraPasses?: number;
	// Consecutive PDS throttles without a successful worker batch.
	rateLimitRetries?: number;
};

export function parseAccountDeletionData(
	json: unknown,
): AccountDeletionJobData {
	const data = json as Record<string, unknown>;
	return {
		deletePdsData: Boolean(data.deletePdsData ?? false),
		totalRecords: Number(data.totalRecords ?? 0),
		deletedRecords: Number(data.deletedRecords ?? 0),
		currentStep: data.currentStep ? String(data.currentStep) : undefined,
		countedDynamicSteps: Array.isArray(data.countedDynamicSteps)
			? data.countedDynamicSteps.map((step) => String(step))
			: undefined,
		stepBaseline:
			data.stepBaseline != null ? Number(data.stepBaseline) : undefined,
		refused: Array.isArray(data.refused) ? data.refused.map(String) : undefined,
		stoppedSteps: Array.isArray(data.stoppedSteps)
			? data.stoppedSteps.map(String)
			: undefined,
		extraPasses:
			data.extraPasses != null ? Number(data.extraPasses) : undefined,
		rateLimitRetries:
			typeof data.rateLimitRetries === "number" &&
			Number.isSafeInteger(data.rateLimitRetries) &&
			data.rateLimitRetries >= 0
				? data.rateLimitRetries
				: undefined,
	};
}

export function buildAccountDeletionData(
	partial: Partial<AccountDeletionJobData> & { deletePdsData: boolean },
): AccountDeletionJobData {
	return {
		totalRecords: 0,
		deletedRecords: 0,
		...partial,
	};
}

export function toAccountDeletionJobDto(
	job: BackgroundJob,
): AccountDeletionJobDto {
	const data = parseAccountDeletionData(job.data);
	return {
		id: job.id,
		status: job.status,
		totalRecords: data.totalRecords,
		deletedRecords: data.deletedRecords,
		currentStep: data.currentStep,
		lastError: job.lastError ?? undefined,
		createdAt: job.createdAt.toISOString(),
	};
}
