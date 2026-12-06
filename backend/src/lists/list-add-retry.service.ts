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
import type { AddToListDto } from "./dto/list.dto";
import {
	LIST_ADD_RETRY_JOB,
	type ListAddRetryData,
	listAddRetryCoordinates,
} from "./list-add-retry-policy";
import { ListAddRetryStore } from "./list-add-retry-store";
import { processDueListAdd } from "./list-add-retry-worker";
import { type ATSession, ListsService } from "./lists.service";

const POLL_INTERVAL_MS = 15_000;

@Injectable()
export class ListAddRetryService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(ListAddRetryService.name);
	private busy = false;
	private timer?: ReturnType<typeof setInterval>;

	constructor(
		private readonly auth: AuthService,
		private readonly prisma: PrismaService,
		private readonly privacy: ContentPrivacyCoordinator,
		private readonly lists: ListsService,
		private readonly store: ListAddRetryStore,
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
		if (!list) return null;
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
		const target = wantsOffer ? await this.publicTarget(did, slug, dto) : null;
		const identity = target
			? { recordKey: TID.nextStr(), createdAt: new Date() }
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
		return accepted;
	}

	async cancelForMembership(did: string, slug: string, dto: AddToListDto) {
		const item = listAddRetryCoordinates.safeParse(dto);
		if (
			!item.success ||
			(dto.seasonNumber ?? 0) !== 0 ||
			(dto.episodeNumber ?? 0) !== 0
		)
			return false;
		const list = await this.prisma.list.findUnique({
			where: { userDid_slug: { userDid: did, slug } },
			select: { rkey: true },
		});
		return list
			? this.store.cancel(did, { listRkey: list.rkey, ...item.data })
			: false;
	}

	private async tick() {
		if (this.busy) return;
		this.busy = true;
		try {
			await processDueListAdd(
				this.store,
				(job, data, run) =>
					this.privacy.write(
						job.userDid,
						"lists",
						data.listRkey,
						() => run(this.isPublic(job.userDid)),
						"list_add_retry",
						true,
					),
				(job, data) => this.retry(job.userDid, data, job.createdAt),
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
