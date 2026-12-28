import { captureProductEvent } from "../analytics/capture";
import { BackendEnv } from "../config/env.schema";
import { TID } from "@atproto/common";
import {
	ConflictException,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import { AuthService } from "../auth/auth.service";
import { PdsWriteRateLimitException } from "../common/pds-request-error";
import { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import { watchOperation } from "../privacy/watch-operation";
import { PrismaService } from "../prisma/prisma.service";
import type { AddToListDto, PendingListAddDto } from "./dto/list.dto";
import {
	LIST_ADD_RETRY_JOB,
	type ListAddRetryData,
	listAddRetryCoordinates,
	listAddRetryData,
	LIST_ADD_RETRY_MAX_AGE_MS,
} from "./list-add-retry-policy";
import { ListAddRetryStore } from "./list-add-retry-store";
import { processDueListAdd } from "./list-add-retry-worker";
import { type ATSession, ListsService } from "./lists.service";
import { dbDateFromMs, dbDateFromNow, dbNow, nowMs } from "../common/time";

const POLL_INTERVAL_MS = 15_000;

@Injectable()
export class ListAddRetryService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(ListAddRetryService.name);
	private busy = false;
	private lastCleaned = 0;
	private timer?: ReturnType<typeof setInterval>;

	constructor(
		private readonly auth: AuthService,
		private readonly prisma: PrismaService,
		private readonly privacy: ContentPrivacyCoordinator,
		private readonly lists: ListsService,
		private readonly store: ListAddRetryStore,
		private readonly config: BackendEnv,
	) {}

	onModuleInit() {
		this.timer = setInterval(() => {
			void this.tick();
		}, POLL_INTERVAL_MS);
		this.timer.unref();
	}

	onModuleDestroy() {
		clearInterval(this.timer);
	}

	isPublic(did: string) {
		const context = watchOperation.getStore();
		return context?.did === did && context.visibility === "public";
	}

	private async publicTarget(did: string, slug: string, dto: AddToListDto) {
		if (
			!this.isPublic(did) ||
			dto.seasonNumber !== undefined ||
			dto.episodeNumber !== undefined ||
			dto.notes !== undefined
		)
			return null;
		const item = listAddRetryCoordinates.safeParse(dto);
		if (!item.success) return null;
		const list = await this.prisma.list.findUnique({
			where: { userDid_slug: { userDid: did, slug } },
			select: { rkey: true },
		});
		if (!list || watchOperation.getStore()?.repository?.skey !== list.rkey)
			return null;
		return { listRkey: list.rkey, ...item.data };
	}

	/** Old clients do not opt in or get an offer. This never accepts the offer. */
	async attempt(
		did: string,
		session: ATSession,
		slug: string,
		dto: AddToListDto,
		wantsOffer: boolean,
	) {
		const target = await this.publicTarget(did, slug, dto);
		const active = target
			? await this.store.blocksForegroundAdd(did, target)
			: null;
		if (active)
			throw new ConflictException(
				active === "unconfirmed"
					? "The previous add could not be confirmed."
					: "This add is already waiting to retry.",
			);
		const identity =
			wantsOffer && target
				? { recordKey: TID.nextStr(), createdAt: dbNow() }
				: undefined;
		try {
			const result = await this.lists.addToList(
				did,
				session,
				slug,
				dto,
				identity,
			);
			if (target) {
				await this.store
					.cancel(did, target)
					.catch(() => this.logger.warn("Retry offer could not be cleared"));
			}
			return result;
		} catch (error) {
			if (error instanceof PdsWriteRateLimitException && target && identity) {
				try {
					const offer = await this.store.offer(
						did,
						target,
						identity.recordKey,
						error,
					);
					if (offer) error.retryOffer = offer;
				} catch {
					this.logger.warn("Retry offer could not be saved");
				}
			}
			throw error;
		}
	}

	async accept(did: string, slug: string, dto: AddToListDto, token: string) {
		const target = await this.publicTarget(did, slug, dto);
		if (!target) throw new NotFoundException("Pending add not found");
		const accepted = await this.store.accept(did, target, token);
		if (!accepted)
			throw new ConflictException("This retry offer is no longer available.");
		if (!accepted.alreadyQueued)
			captureProductEvent(this.config, did, "list_add_retry_queued");
		return { notBefore: accepted.notBefore };
	}

	async remove(
		did: string,
		session: ATSession,
		slug: string,
		dto: AddToListDto,
	) {
		const item = listAddRetryCoordinates.safeParse(dto);
		const target =
			item.success &&
			(dto.seasonNumber ?? 0) === 0 &&
			(dto.episodeNumber ?? 0) === 0
				? await this.prisma.list.findUnique({
						where: { userDid_slug: { userDid: did, slug } },
						select: { rkey: true },
					})
				: null;
		const membership =
			target && item.success ? { listRkey: target.rkey, ...item.data } : null;
		if (membership) await this.store.cancel(did, membership);
		await this.lists.removeFromList(
			did,
			session,
			slug,
			dto.mediaType,
			dto.mediaId,
			dto.seasonNumber,
			dto.episodeNumber,
		);
		if (membership) {
			await this.store.removeUncertain(did, membership, (recordKey) =>
				this.lists.removeUnconfirmedRecord(session, membership, recordKey),
			);
		}
	}

	async cancel(did: string, slug: string, dto: AddToListDto, token: string) {
		const item = listAddRetryCoordinates.safeParse(dto);
		const list =
			item.success &&
			(await this.prisma.list.findUnique({
				where: { userDid_slug: { userDid: did, slug } },
				select: { rkey: true },
			}));
		if (
			!list ||
			!item.success ||
			!(await this.store.cancel(
				did,
				{ listRkey: list.rkey, ...item.data },
				token,
			))
		) {
			throw new ConflictException("This add is no longer waiting to retry.");
		}
	}

	async pending(did: string): Promise<PendingListAddDto[]> {
		const jobs = await this.prisma.backgroundJob.findMany({
			where: {
				userDid: did,
				type: LIST_ADD_RETRY_JOB,
				status: { in: ["queued", "running", "unconfirmed"] },
				createdAt: { gt: dbDateFromNow(-LIST_ADD_RETRY_MAX_AGE_MS) },
			},
			orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
			take: 100,
		});
		const data = jobs.flatMap((job) => {
			const parsed = listAddRetryData.safeParse(job.data);
			return parsed.success ? [{ job, intent: parsed.data }] : [];
		});
		if (!data.length) return [];
		const lists = await this.prisma.list.findMany({
			where: { userDid: did, rkey: { in: data.map((v) => v.intent.listRkey) } },
			select: { slug: true, rkey: true },
		});
		const slugs = new Map(lists.map((l) => [l.rkey, l.slug]));
		return data.flatMap(({ job, intent }) => {
			const slug = slugs.get(intent.listRkey);
			if (!slug) return [];
			const status =
				job.status === "running" &&
				job.startedAt &&
				nowMs() - job.startedAt.getTime() > 5 * 60_000
					? "unconfirmed"
					: job.status;
			if (
				status !== "queued" &&
				status !== "running" &&
				status !== "unconfirmed"
			)
				return [];
			return [
				{
					slug,
					mediaType: intent.mediaType,
					mediaId: intent.mediaId,
					token: intent.offerToken,
					status,
					notBefore: job.nextRunAt.toISOString(),
				},
			];
		});
	}

	private async tick() {
		if (this.busy) return;
		this.busy = true;
		try {
			const now = nowMs();
			if (now - this.lastCleaned >= 3600000) {
				await this.prisma.backgroundJob.deleteMany({
					where: {
						type: LIST_ADD_RETRY_JOB,
						createdAt: {
							lte: dbDateFromMs(now - 2 * LIST_ADD_RETRY_MAX_AGE_MS),
						},
					},
				});
				this.lastCleaned = now;
			}
			await processDueListAdd(
				this.store,
				async (job, data, run) => {
					try {
						return await this.privacy.write(
							job.userDid,
							"lists",
							data.listRkey,
							() => run(this.isPublic(job.userDid)),
							"list_add_retry",
							true,
						);
					} catch (error) {
						// A lock or migrating List must not pin the head of the queue.
						// Compare-and-swap only an unchanged job that was never claimed.
						await this.store.postpone(job);
						throw error;
					}
				},
				(job, data) => this.retry(job.userDid, data, job.createdAt),
				(did, outcome) =>
					captureProductEvent(this.config, did, "list_add_retry_finished", {
						outcome,
					}),
			);
		} catch (error) {
			if (
				error instanceof NotFoundException ||
				error instanceof ConflictException
			)
				return;
			this.logger.warn("List add retry tick did not complete");
		} finally {
			this.busy = false;
		}
	}

	private async retry(did: string, data: ListAddRetryData, createdAt: Date) {
		const list = await this.prisma.list.findUnique({
			where: { userDid_rkey: { userDid: did, rkey: data.listRkey } },
			select: { slug: true },
		});
		if (!list) return "cancelled";
		const session = await this.auth.restore(did);
		if (!session || session.did !== did) return "cancelled";
		await this.lists.addToList(
			did,
			session as ATSession,
			list.slug,
			{
				mediaType: data.mediaType,
				mediaId: data.mediaId,
			},
			{ recordKey: data.recordKey, createdAt },
		);
		return "saved";
	}

	/** Exposed in tests and diagnostic tooling; never requeue interrupted work. */
	static readonly jobType = LIST_ADD_RETRY_JOB;
}
