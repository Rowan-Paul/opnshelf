import type { PrismaService } from "../prisma/prisma.service";
import { dbDateFromMs, dbNow, nowMs } from "../common/time";

export const CONTENT_PRIVACY_THROTTLE_JOB = "content_privacy_throttle";
/** Refusals in a row without one more copied record before the User has to
 * retry. A real request window lets something through after the wait. */
const MAX_REFUSALS = 5;
/** The longest documented PDS window. A longer wait is a refusal. */
const MAX_WAIT_SECONDS = 24 * 60 * 60;
const jobId = (did: string) => `content-privacy-throttle:${did}`;

/** Remembers, per account, that its PDS limits requests. Stored as a job so a
 * restart keeps the deadline. Waiting is only a filter on which migration runs
 * next: it holds no lock and no connection, and other accounts continue. */
export class ContentPrivacyThrottle {
	constructor(private readonly prisma: PrismaService) {}

	async waitingAccounts() {
		const jobs = await this.prisma.backgroundJob.findMany({
			where: {
				type: CONTENT_PRIVACY_THROTTLE_JOB,
				status: "waiting_retry",
				nextRunAt: { gt: dbNow() },
			},
			select: { userDid: true },
		});
		return jobs.map((job) => job.userDid);
	}
	/** Five moves at once can spend a small allowance without finishing one, so
	 * an account that was refused moves one record at a time from then on. */
	async limited(did: string) {
		return !!(await this.load(did))?.limited;
	}
	/** Returns false when waiting no longer helps. */
	async refused(did: string, seconds: number, progressed: boolean) {
		const refusals = progressed
			? 1
			: ((await this.load(did))?.refusals ?? 0) + 1;
		if (refusals >= MAX_REFUSALS || seconds > MAX_WAIT_SECONDS) return false;
		await this.save(did, seconds, { limited: true, refusals });
		return true;
	}
	/** A finished run ends a row of refusals. Pause when the PDS reports that
	 * little is left, so the User's own requests are not the ones refused. */
	async succeeded(did: string, lowBudgetSeconds: number | undefined) {
		const pause =
			lowBudgetSeconds && lowBudgetSeconds <= MAX_WAIT_SECONDS
				? lowBudgetSeconds
				: 0;
		const current = await this.load(did);
		if (!pause && !current?.refusals) return;
		await this.save(did, pause, {
			limited: !!current?.limited,
			refusals: 0,
		});
	}
	async clear(did: string) {
		await this.prisma.backgroundJob.deleteMany({ where: { id: jobId(did) } });
	}
	private async load(did: string) {
		const job = await this.prisma.backgroundJob.findUnique({
			where: { id: jobId(did) },
			select: { data: true },
		});
		if (!job) return undefined;
		const data = job.data as { limited?: unknown; refusals?: unknown };
		return {
			limited: data.limited === true,
			refusals: typeof data.refusals === "number" ? data.refusals : 0,
		};
	}
	private async save(
		did: string,
		seconds: number,
		data: { limited: boolean; refusals: number },
	) {
		const values = {
			status: "waiting_retry",
			nextRunAt: dbDateFromMs(nowMs() + seconds * 1000),
			data,
		};
		await this.prisma.backgroundJob.upsert({
			where: { id: jobId(did) },
			create: {
				id: jobId(did),
				type: CONTENT_PRIVACY_THROTTLE_JOB,
				userDid: did,
				...values,
			},
			update: values,
		});
	}
}
