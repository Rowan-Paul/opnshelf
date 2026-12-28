import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { BackgroundJob } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	LIST_ADD_RETRY_JOB,
	LIST_ADD_RETRY_MAX_AGE_MS,
	type ListAddRetryData,
	listAddRetryData,
	listAddRetryExpired,
	listAddRetryJobId,
	safeListRetryAt,
} from "./list-add-retry-policy";
import { dbDateFromMs, dbNow } from "../common/time";

function blockingStatus(job: BackgroundJob | null, now: Date) {
	return job &&
		!listAddRetryExpired(job.createdAt, now) &&
		["queued", "running", "unconfirmed"].includes(job.status)
		? job.status
		: null;
}

type RetryTarget = Pick<ListAddRetryData, "listRkey" | "mediaId" | "mediaType">;
export type ListAddRetryOffer = {
	token: string;
	notBefore: string;
};

/** Calls that change List intent run within the existing content account lock. */
/** How a queued add ended; `settle` answers null while it waits to try again. */
export type ListAddRetryOutcome = "saved" | "cancelled" | "unconfirmed";

@Injectable()
export class ListAddRetryStore {
	constructor(private readonly prisma: PrismaService) {}

	async blocksForegroundAdd(
		userDid: string,
		target: RetryTarget,
		now = dbNow(),
	) {
		const id = listAddRetryJobId(userDid, target.listRkey, target);
		const job = await this.prisma.backgroundJob.findUnique({ where: { id } });
		return blockingStatus(job, now);
	}

	async offer(
		userDid: string,
		target: RetryTarget,
		recordKey: string,
		error: unknown,
		now = dbNow(),
	): Promise<ListAddRetryOffer | null> {
		const nextRunAt = safeListRetryAt(error, now, now, 0);
		if (!nextRunAt) return null;
		const id = listAddRetryJobId(userDid, target.listRkey, target);
		const current = await this.prisma.backgroundJob.findUnique({
			where: { id },
		});
		// A repeated failed foreground add must not replace an already queued write.
		if (blockingStatus(current, now)) return null;
		if (
			(await this.prisma.backgroundJob.count({
				where: {
					userDid,
					type: LIST_ADD_RETRY_JOB,
					status: { in: ["offered", "queued", "running", "unconfirmed"] },
					createdAt: {
						gt: dbDateFromMs(now.getTime() - LIST_ADD_RETRY_MAX_AGE_MS),
					},
				},
			})) >= 20
		)
			return null;
		const data = listAddRetryData.parse({
			...target,
			recordKey,
			attempts: 0,
			offerToken: randomUUID(),
		});
		const state = {
			status: "offered",
			data,
			nextRunAt,
			createdAt: now,
			startedAt: null,
			completedAt: null,
			lastError: null,
		};
		await this.prisma.backgroundJob.upsert({
			where: { id },
			create: { id, type: LIST_ADD_RETRY_JOB, userDid, ...state },
			update: state,
		});
		return { token: data.offerToken, notBefore: nextRunAt.toISOString() };
	}

	async accept(
		userDid: string,
		target: RetryTarget,
		token: string,
		now = dbNow(),
	) {
		const id = listAddRetryJobId(userDid, target.listRkey, target);
		const job = await this.prisma.backgroundJob.findUnique({ where: { id } });
		const data = listAddRetryData.safeParse(job?.data);
		if (
			!job ||
			!data.success ||
			data.data.offerToken !== token ||
			listAddRetryExpired(job.createdAt, now)
		)
			return null;
		if (job.status !== "offered" && job.status !== "queued") return null;
		const result = await this.prisma.backgroundJob.updateMany({
			where: {
				id,
				userDid,
				type: LIST_ADD_RETRY_JOB,
				status: job.status,
				updatedAt: job.updatedAt,
			},
			data: { status: "queued" },
		});
		return result.count === 1
			? {
					notBefore: job.nextRunAt.toISOString(),
					alreadyQueued: job.status === "queued",
				}
			: null;
	}

	async cancel(userDid: string, target: RetryTarget, token?: string) {
		const id = listAddRetryJobId(userDid, target.listRkey, target);
		const job = token
			? await this.prisma.backgroundJob.findUnique({ where: { id } })
			: null;
		if (token) {
			const data = listAddRetryData.safeParse(job?.data);
			if (!job || !data.success || data.data.offerToken !== token) return false;
		}
		const result = await this.prisma.backgroundJob.deleteMany({
			where: {
				id,
				userDid,
				type: LIST_ADD_RETRY_JOB,
				status: { in: ["offered", "queued"] },
				...(job ? { updatedAt: job.updatedAt } : {}),
			},
		});
		return result.count === 1;
	}

	/** Reconcile only an explicit removal, while holding the content lock. */
	async removeUncertain(
		userDid: string,
		target: RetryTarget,
		removeRecord: (recordKey: string) => Promise<void>,
	) {
		const id = listAddRetryJobId(userDid, target.listRkey, target);
		const job = await this.prisma.backgroundJob.findUnique({ where: { id } });
		if (!job || !["running", "unconfirmed"].includes(job.status)) return;
		const data = listAddRetryData.parse(job.data);
		if (
			data.listRkey !== target.listRkey ||
			data.mediaType !== target.mediaType ||
			data.mediaId !== target.mediaId
		) {
			throw new Error("Retry target did not match the removal");
		}
		await removeRecord(data.recordKey);
		await this.prisma.backgroundJob.deleteMany({
			where: {
				id,
				userDid,
				type: LIST_ADD_RETRY_JOB,
				status: job.status,
				updatedAt: job.updatedAt,
			},
		});
	}

	async due(now = dbNow()) {
		return this.prisma.backgroundJob.findFirst({
			where: {
				type: LIST_ADD_RETRY_JOB,
				status: "queued",
				nextRunAt: { lte: now },
				createdAt: {
					gt: dbDateFromMs(now.getTime() - LIST_ADD_RETRY_MAX_AGE_MS),
				},
			},
			orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
		});
	}

	async postpone(job: BackgroundJob, now = dbNow()) {
		await this.prisma.backgroundJob.updateMany({
			where: {
				id: job.id,
				userDid: job.userDid,
				type: LIST_ADD_RETRY_JOB,
				status: "queued",
				updatedAt: job.updatedAt,
				nextRunAt: { lte: now },
			},
			data: { nextRunAt: dbDateFromMs(now.getTime() + 60000) },
		});
	}

	async claim(job: BackgroundJob, now = dbNow()) {
		const data = listAddRetryData.safeParse(job.data);
		if (!data.success || listAddRetryExpired(job.createdAt, now)) {
			await this.prisma.backgroundJob.deleteMany({
				where: {
					id: job.id,
					type: LIST_ADD_RETRY_JOB,
					status: "queued",
					updatedAt: job.updatedAt,
				},
			});
			return null;
		}
		const result = await this.prisma.backgroundJob.updateMany({
			where: {
				id: job.id,
				userDid: job.userDid,
				type: LIST_ADD_RETRY_JOB,
				status: "queued",
				updatedAt: job.updatedAt,
				nextRunAt: { lte: now },
			},
			data: { status: "running", startedAt: now },
		});
		return result.count === 1 ? data.data : null;
	}

	async settle(
		job: BackgroundJob,
		data: ListAddRetryData,
		result:
			| { kind: "saved" }
			| { kind: "cancelled" }
			| { kind: "failed"; error: unknown },
		now = dbNow(),
	): Promise<ListAddRetryOutcome | null> {
		const where = {
			id: job.id,
			userDid: job.userDid,
			type: LIST_ADD_RETRY_JOB,
			status: "running",
		};
		if (result.kind === "saved" || result.kind === "cancelled") {
			await this.prisma.backgroundJob.deleteMany({ where });
			return result.kind;
		}
		const attempts = data.attempts + 1;
		const nextRunAt = safeListRetryAt(
			result.error,
			now,
			job.createdAt,
			attempts,
		);
		await this.prisma.backgroundJob.updateMany({
			where,
			data: nextRunAt
				? {
						status: "queued",
						nextRunAt,
						startedAt: null,
						data: { ...data, attempts },
					}
				: {
						status: "unconfirmed",
						completedAt: now,
						lastError: "retry_not_safe",
					},
		});
		return nextRunAt ? null : "unconfirmed";
	}
}
