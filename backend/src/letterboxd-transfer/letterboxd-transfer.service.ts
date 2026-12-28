import { Agent } from "@atproto/api";
import {
	BadRequestException,
	ConflictException,
	HttpException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	type OnModuleDestroy,
	type OnModuleInit,
	ServiceUnavailableException,
} from "@nestjs/common";
import {
	captureProductEvent,
	isProductAnalyticsEnabled,
} from "../analytics/capture";
import type { AuthService } from "../auth/auth.service";
import { AUTH_SERVICE } from "../auth/auth.tokens";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { paginateItems } from "../common/pagination";
import { requestContext } from "../common/request-id";
import { BackendEnv } from "../config/env.schema";
import type {
	LetterboxdTransfer,
	LetterboxdTransferItem,
	LetterboxdTransferTitle,
	Prisma,
} from "../generated/client";
import {
	IntegrationError,
	IntegrationUnavailable,
	integrationFailure,
} from "../integrations/integration-error";
import { rankMovieMatchCandidates } from "../integrations/match-candidates";
import { syncPdsSession } from "../integrations/sync-pds";
import { main as reviewSchema } from "../lexicons/xyz/opnshelf/review";
import type { Main as ReviewRecord } from "../lexicons/xyz/opnshelf/review.defs";
import { ListsService } from "../lists/lists.service";
import { MoviesService } from "../movies/movies.service";
import { createWatchDateParser } from "../popfeed-sync/popfeed-records";
import { PrismaService } from "../prisma/prisma.service";
import { AccountWriteGate } from "../privacy/account-write-gate";
import { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import {
	createWatchAgent,
	type WatchAgent,
	watchOperation,
} from "../privacy/watch-operation";
import { WatchPrivacyCoordinator } from "../privacy/watch-privacy-coordinator";
import { type ATSession, RatingsService } from "../ratings/ratings.service";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import {
	ExportError,
	type ItemData,
	type ParsedFile,
	parseExport,
	type TransferKind,
} from "./letterboxd-export";
import {
	calendarDateFormatter,
	type Existing,
	matchTitle,
	type Outcome,
	type PlanItem,
	planTransfer,
	RECORD_TYPES,
	type TransferOptions,
	transferRkey,
} from "./transfer-plan";
import { runInBackground } from "../tmdb/tmdb-pacer";
import {
	dbDateFromMs,
	dbDateFromNow,
	dbDateOf,
	dbNow,
	epochMs,
	nowMs,
} from "../common/time";

type RecordType = (typeof RECORD_TYPES)[TransferKind];
type Counts = Record<Outcome, number>;
export type TransferRecordSummary = { type: RecordType } & Counts;
export type TransferSummary = {
	/** Names the upload a confirmation is for. */
	id?: string;
	status: "none" | "matching" | "ready" | "transferring" | "completed";
	createdAt?: string;
	completedAt?: string;
	/** Films matched so far, while status is `matching`. */
	matched: number;
	titles: number;
	unresolvedTitles: number;
	/** Rows from the export's deleted folder. */
	deleted: number;
	files: ParsedFile[];
	records: TransferRecordSummary[];
	options?: TransferOptions;
	/** Why the transfer is waiting, with the time it resumes. */
	waiting?: string;
	resumesAt?: string;
};
export type TransferIssue = {
	id: string;
	name: string;
	year?: number;
	type?: RecordType;
	reason?: string;
	opnshelfRating?: number;
	letterboxdRating?: number;
	choice?: "opnshelf" | "letterboxd";
};

const WRITTEN_WATCH = { kind: "watch", outcome: "transferred" };
const DEFAULT_OPTIONS: TransferOptions = {
	watches: true,
	ratings: true,
	reviews: true,
	watchlist: true,
	lists: true,
	includeDeleted: false,
	reviewSpoilers: false,
};
const OUTCOMES: Outcome[] = [
	"pending",
	"transferred",
	"existing",
	"conflict",
	"unresolved",
	"failed",
	"excluded",
];
const TYPES = Object.values(RECORD_TYPES);
const RUN_MS = 20_000;
const LEASE_MS = 120_000;
const MATCH_BATCH = 40;
/** One film lookup; inside RUN_MS, so a stall ends the run, not the lease. */
const MATCH_TIMEOUT_MS = 15_000;
const REVIEW_COLLECTION = "xyz.opnshelf.review";

type ItemWithTitle = LetterboxdTransferItem & {
	title: LetterboxdTransferTitle;
};

/**
 * The one-time transfer from a Letterboxd account export (ADR 0056): read the
 * export, match its films, show what would change, and after the User confirms
 * write ordinary Opnshelf records in the background.
 */
@Injectable()
export class LetterboxdTransferService
	implements OnModuleInit, OnModuleDestroy
{
	private readonly logger = new Logger(LetterboxdTransferService.name);
	private timer: NodeJS.Timeout | null = null;
	private running = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly config: BackendEnv,
		private readonly movies: MoviesService,
		private readonly ratings: RatingsService,
		private readonly lists: ListsService,
		private readonly watchPrivacy: WatchPrivacyCoordinator,
		private readonly contentPrivacy: ContentPrivacyCoordinator,
		@Inject(AUTH_SERVICE) private readonly auth: Pick<AuthService, "restore">,
		private readonly accountWrites: AccountWriteGate,
	) {}

	onModuleInit() {
		if (this.config.NODE_ENV !== "test")
			this.timer = setInterval(() => this.kick(), 5000).unref();
	}
	onModuleDestroy() {
		if (this.timer) clearInterval(this.timer);
	}

	private current(userDid: string) {
		return this.prisma.letterboxdTransfer.findFirst({
			where: { userDid },
			orderBy: { createdAt: "desc" },
		});
	}
	private async require(userDid: string, ...statuses: string[]) {
		const transfer = await this.current(userDid);
		if (!transfer) throw new NotFoundException("No Letterboxd transfer found.");
		if (!statuses.includes(transfer.status))
			throw new ConflictException(
				transfer.status === "transferring"
					? "The transfer is running. Wait until it finishes."
					: "The transfer is not ready for this yet.",
			);
		return transfer;
	}

	/** Replaces any earlier transfer; records it already wrote stay untouched. */
	async upload(userDid: string, zip: Uint8Array) {
		const previous = await this.current(userDid);
		if (previous?.status === "transferring")
			throw new ConflictException(
				"A transfer is running. Wait until it finishes before uploading again.",
			);
		let parsed: ReturnType<typeof parseExport>;
		try {
			parsed = parseExport(zip);
		} catch (error) {
			if (error instanceof ExportError)
				throw new BadRequestException(error.message);
			throw error;
		}
		const titles = new Map<string, { name: string; year: number }>();
		for (const item of parsed.items)
			titles.set(`${item.year}:${item.name}`, {
				name: item.name,
				year: item.year,
			});
		await this.prisma.$transaction(
			async (tx) => {
				// Decided here, not from the read above: a confirmation that landed
				// in between has started writing and is not thrown away.
				await tx.letterboxdTransfer.deleteMany({
					where: { userDid, status: { not: "transferring" } },
				});
				if (await tx.letterboxdTransfer.count({ where: { userDid } }))
					throw new ConflictException(
						"A transfer is running. Wait until it finishes before uploading again.",
					);
				const transfer = await tx.letterboxdTransfer.create({
					data: {
						userDid,
						status: titles.size ? "matching" : "ready",
						files: parsed.files,
					},
				});
				await tx.letterboxdTransferTitle.createMany({
					data: [...titles.values()].map((title) => ({
						...title,
						transferId: transfer.id,
					})),
				});
				const ids = new Map(
					(
						await tx.letterboxdTransferTitle.findMany({
							where: { transferId: transfer.id },
							select: { id: true, name: true, year: true },
						})
					).map((title) => [`${title.year}:${title.name}`, title.id]),
				);
				await tx.letterboxdTransferItem.createMany({
					data: parsed.items.map((item, position) => ({
						transferId: transfer.id,
						titleId: ids.get(`${item.year}:${item.name}`) ?? "",
						kind: item.kind,
						sourceKey: item.sourceKey,
						deleted: item.deleted,
						position,
						data: item.data,
					})),
				});
			},
			{ timeout: 60_000 },
		);
		this.kick();
		return this.summary(userDid);
	}

	/** Start work now instead of waiting for the next poll. */
	private kick() {
		if (this.timer) void runInBackground(() => this.tick());
	}

	async discard(userDid: string) {
		const transfer = isProductAnalyticsEnabled(this.config)
			? await this.prisma.letterboxdTransfer
					.findFirst({
						where: { userDid },
						orderBy: { createdAt: "desc" },
						select: { status: true },
					})
					.catch(() => null)
			: null;
		const { count } = await this.prisma.letterboxdTransfer.deleteMany({
			where: { userDid },
		});
		if (transfer && count)
			captureProductEvent(
				this.config,
				userDid,
				"letterboxd_transfer_discarded",
				{ status: transfer.status },
			);
	}

	private options(transfer: LetterboxdTransfer): TransferOptions {
		const { watchesBeforeRun: _, ...chosen } = this.storedOptions(transfer);
		return { ...DEFAULT_OPTIONS, ...chosen };
	}

	/** The User's choices, and how many Watches earlier runs already wrote. */
	private storedOptions(transfer: LetterboxdTransfer) {
		return (transfer.options ?? {}) as Partial<TransferOptions> & {
			watchesBeforeRun?: number;
		};
	}

	private countItems(
		transferId: string,
		where: Prisma.LetterboxdTransferItemWhereInput,
	) {
		return this.prisma.letterboxdTransferItem.count({
			where: { transferId, ...where },
		});
	}

	private async existing(userDid: string): Promise<Existing> {
		const [user, watches, ratings, reviews, lists] = await Promise.all([
			this.prisma.user.findUniqueOrThrow({
				where: { did: userDid },
				select: { timezone: true },
			}),
			this.prisma.trackedMovie.findMany({
				where: { userDid, status: "watched" },
				select: { rkey: true, movieId: true, watchedDate: true },
			}),
			this.prisma.rating.findMany({
				where: { userDid, mediaType: "movie" },
				select: { mediaId: true, rating: true },
			}),
			this.prisma.review.findMany({
				where: { userDid, mediaType: "movie" },
				select: { rkey: true, mediaId: true, markdown: true },
			}),
			this.prisma.list.findMany({
				where: { userDid },
				select: {
					name: true,
					slug: true,
					isDefault: true,
					items: { where: { mediaType: "movie" }, select: { mediaId: true } },
				},
			}),
		]);
		const ids = (list: (typeof lists)[number]) =>
			new Set(list.items.map((item) => item.mediaId));
		const watchlist = lists.find(
			(list) => list.isDefault && list.slug === "watchlist",
		);
		const calendarDate = calendarDateFormatter(user.timezone);
		return {
			watches: watches.map((watch) => ({
				rkey: watch.rkey,
				movieId: watch.movieId,
				date: watch.watchedDate ? calendarDate(watch.watchedDate) : null,
			})),
			ratings: new Map(ratings.map((r) => [r.mediaId, r.rating])),
			reviews: reviews.map((review) => ({
				rkey: review.rkey,
				movieId: review.mediaId,
				markdown: review.markdown,
			})),
			watchlist: watchlist ? ids(watchlist) : new Set(),
			lists: new Map(
				lists
					.filter((list) => !list.isDefault)
					.map((list) => [list.name.toLowerCase(), ids(list)]),
			),
		};
	}

	private async plan(
		transfer: LetterboxdTransfer,
		options: TransferOptions,
		where: Prisma.LetterboxdTransferItemWhereInput = {},
	) {
		const items = await this.prisma.letterboxdTransferItem.findMany({
			where: { transferId: transfer.id, ...where },
			orderBy: { position: "asc" },
			include: { title: true },
		});
		const planItems = items.map(
			(item): PlanItem => ({
				id: item.id,
				kind: item.kind as TransferKind,
				rkey: transferRkey(
					transfer.userDid,
					item.kind as TransferKind,
					item.sourceKey,
				),
				deleted: item.deleted,
				titleId: item.titleId,
				movieId: item.title.status === "matched" ? item.title.movieId : null,
				data: item.data as ItemData,
				choice: item.choice,
			}),
		);
		return {
			items,
			plan: planTransfer(
				planItems,
				await this.existing(transfer.userDid),
				options,
			),
		};
	}

	async summary(
		userDid: string,
		includeDeleted?: boolean,
	): Promise<TransferSummary> {
		const transfer = await this.current(userDid);
		const empty = (): Counts =>
			Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Counts;
		const counts = new Map(TYPES.map((type) => [type, empty()]));
		if (!transfer)
			return {
				status: "none",
				matched: 0,
				titles: 0,
				unresolvedTitles: 0,
				deleted: 0,
				files: [],
				records: [],
			};
		const [titles, deleted] = await Promise.all([
			this.prisma.letterboxdTransferTitle.groupBy({
				by: ["status"],
				where: { transferId: transfer.id },
				_count: true,
			}),
			this.prisma.letterboxdTransferItem.count({
				where: { transferId: transfer.id, deleted: true },
			}),
		]);
		const titleCount = (status: string) =>
			titles.find((group) => group.status === status)?._count ?? 0;
		const options = {
			...this.options(transfer),
			...(transfer.status === "ready" && includeDeleted !== undefined
				? { includeDeleted }
				: {}),
		};
		if (transfer.status === "ready") {
			const { items, plan } = await this.plan(transfer, options);
			for (const item of items) {
				const outcome = plan.get(item.id)?.outcome ?? "excluded";
				const row = counts.get(RECORD_TYPES[item.kind as TransferKind]);
				if (row) row[outcome]++;
			}
		} else if (transfer.status !== "matching") {
			const groups = await this.prisma.letterboxdTransferItem.groupBy({
				by: ["kind", "outcome"],
				where: { transferId: transfer.id },
				_count: true,
			});
			for (const group of groups) {
				const row = counts.get(RECORD_TYPES[group.kind as TransferKind]);
				if (row && group.outcome) row[group.outcome as Outcome] = group._count;
			}
		}
		const waiting =
			transfer.status !== "ready" &&
			transfer.status !== "completed" &&
			transfer.lastError &&
			transfer.nextRunAt > dbNow();
		return {
			id: transfer.id,
			status: transfer.status as TransferSummary["status"],
			createdAt: transfer.createdAt.toISOString(),
			completedAt: transfer.completedAt?.toISOString(),
			matched: titleCount("matched") + titleCount("unresolved"),
			titles: titles.reduce((sum, group) => sum + group._count, 0),
			unresolvedTitles: titleCount("unresolved"),
			deleted,
			files: transfer.files as ParsedFile[],
			records: TYPES.map((type) => ({
				type,
				...(counts.get(type) ?? empty()),
			})),
			options,
			...(waiting
				? {
						waiting: transfer.lastError ?? undefined,
						resumesAt: transfer.nextRunAt.toISOString(),
					}
				: {}),
		};
	}

	async issues(
		userDid: string,
		view: "unresolved" | "conflicts" | "failed",
		page: number,
		pageSize: number,
	) {
		const transfer = await this.current(userDid);
		if (!transfer) return paginateItems<TransferIssue>([], page, pageSize);
		if (view === "unresolved") {
			const titles = await this.prisma.letterboxdTransferTitle.findMany({
				where: { transferId: transfer.id, status: "unresolved" },
				orderBy: [{ name: "asc" }, { year: "asc" }],
			});
			return paginateItems(
				titles.map(
					(title): TransferIssue => ({
						id: title.id,
						name: title.name,
						...(title.year ? { year: title.year } : {}),
					}),
				),
				page,
				pageSize,
			);
		}
		const issue = (
			item: ItemWithTitle,
			reason?: string | null,
		): TransferIssue => ({
			id: item.id,
			name: item.title.name,
			...(item.title.year ? { year: item.title.year } : {}),
			type: RECORD_TYPES[item.kind as TransferKind],
			...(reason ? { reason } : {}),
		});
		if (view === "failed") {
			const items = await this.prisma.letterboxdTransferItem.findMany({
				where: { transferId: transfer.id, outcome: "failed" },
				orderBy: { position: "asc" },
				include: { title: true },
			});
			return paginateItems(
				items.map((item) => issue(item, item.reason)),
				page,
				pageSize,
			);
		}
		return paginateItems(
			(await this.conflicts(transfer)).map(
				({ item, opnshelf, letterboxd }): TransferIssue => ({
					...issue(item),
					opnshelfRating: opnshelf,
					letterboxdRating: letterboxd,
					choice: item.choice === "letterboxd" ? "letterboxd" : "opnshelf",
				}),
			),
			page,
			pageSize,
		);
	}

	/** Ratings of matched films that differ from the Opnshelf Rating. */
	private async conflicts(transfer: LetterboxdTransfer) {
		const [items, ratings] = await Promise.all([
			this.prisma.letterboxdTransferItem.findMany({
				where: {
					transferId: transfer.id,
					kind: "rating",
					title: { status: "matched" },
				},
				orderBy: { position: "asc" },
				include: { title: true },
			}),
			this.prisma.rating.findMany({
				where: { userDid: transfer.userDid, mediaType: "movie" },
				select: { mediaId: true, rating: true },
			}),
		]);
		const current = new Map(ratings.map((r) => [r.mediaId, r.rating]));
		return items.flatMap((item) => {
			const opnshelf = current.get(item.title.movieId ?? "");
			const letterboxd = (item.data as ItemData).rating;
			// A Rating the transfer replaced no longer differs; keep showing the rest.
			return opnshelf === undefined || opnshelf === letterboxd
				? []
				: [{ item, opnshelf, letterboxd }];
		});
	}

	private async title(userDid: string, titleId: string) {
		const transfer = await this.require(userDid, "ready", "completed");
		const title = await this.prisma.letterboxdTransferTitle.findFirst({
			where: { id: titleId, transferId: transfer.id },
		});
		if (!title) throw new NotFoundException("Title not found.");
		return title;
	}

	async matches(userDid: string, titleId: string, query?: string) {
		const title = await this.title(userDid, titleId);
		const search = query?.trim() || title.name;
		return rankMovieMatchCandidates(
			(await this.movies.searchMovies(search)).results,
			title.year || null,
		);
	}

	async resolveTitle(userDid: string, titleId: string, movieId: string) {
		const title = await this.title(userDid, titleId);
		const matchedId = await this.existingMovieId(movieId);
		// The lookup above takes a while. A transfer confirmed on another device
		// meanwhile keeps the films it was confirmed with.
		// Taking the transfer's row first puts this edit in line with a
		// confirmation: it lands wholly before one, or not at all.
		await this.prisma.$transaction(async (tx) => {
			const editable = await tx.letterboxdTransfer.updateMany({
				where: { id: title.transferId, status: { in: ["ready", "completed"] } },
				data: { lastError: null },
			});
			if (!editable.count)
				throw new ConflictException(
					"The transfer is running. Wait until it finishes.",
				);
			await tx.letterboxdTransferTitle.update({
				where: { id: title.id },
				data: { status: "matched", movieId: matchedId },
			});
		});
		return this.summary(userDid);
	}

	/** Confirms the chosen movie exists, asking TMDB only when Opnshelf can't. */
	private async existingMovieId(movieId: string): Promise<string> {
		if (await this.movies.getMovieByTMDBId(movieId)) return movieId;
		const movie = await this.movies
			.getMovieDetails(movieId)
			.catch((error: unknown) => {
				throw this.matchLookupFailure(
					error instanceof TmdbNotFoundError
						? "tmdb_not_found"
						: error instanceof TmdbServiceError
							? "tmdb_service_error"
							: "unexpected_lookup_error",
					error instanceof TmdbNotFoundError ||
						error instanceof TmdbServiceError
						? error.status
						: undefined,
				);
			});
		if (!movie?.id) throw this.matchLookupFailure("missing_movie_id");
		return String(movie.id);
	}

	private matchLookupFailure(
		reason:
			| "tmdb_not_found"
			| "tmdb_service_error"
			| "unexpected_lookup_error"
			| "missing_movie_id",
		upstreamStatus?: number,
	) {
		// Only TMDB answering without a movie means the title is missing. A rate
		// limit or outage says nothing about it, so the User can try again.
		const failure =
			reason === "tmdb_not_found" || reason === "missing_movie_id"
				? new BadRequestException("This title was not found.")
				: new ServiceUnavailableException(
						"This film could not be looked up right now. Try again in a moment.",
					);
		this.logger.warn(
			JSON.stringify({
				event: "letterboxd.match_lookup_failed",
				requestId: requestContext.getStore()?.requestId,
				route: "PUT /letterboxd-transfer/titles/:titleId",
				httpStatus: failure.getStatus(),
				reason,
				upstreamStatus,
			}),
		);
		return failure;
	}

	/** Keep the Opnshelf Rating (the default) or replace it, for one or all. */
	async chooseRating(
		userDid: string,
		choice: "opnshelf" | "letterboxd",
		itemId?: string,
	) {
		const transfer = await this.require(userDid, "ready");
		// Replacing is only ever agreed for conflicts the User has been shown:
		// a film matched later may bring a conflict nobody has seen yet.
		const shown =
			choice === "letterboxd"
				? (await this.conflicts(transfer)).map(({ item }) => item.id)
				: null;
		const result = await this.prisma.letterboxdTransferItem.updateMany({
			where: {
				transferId: transfer.id,
				kind: "rating",
				...(itemId ? { id: itemId } : {}),
				...(shown ? { AND: { id: { in: shown } } } : {}),
			},
			data: { choice: choice === "letterboxd" ? "letterboxd" : null },
		});
		if (itemId && !result.count) throw new NotFoundException("Item not found.");
		return this.summary(userDid);
	}

	private async freeze(
		transfer: LetterboxdTransfer,
		options: TransferOptions,
		where: Prisma.LetterboxdTransferItemWhereInput = {},
	) {
		const changed = () =>
			new ConflictException(
				"This transfer changed on another device. Review it again.",
			);
		const { items, plan } = await this.plan(transfer, options);
		const matchOf = (title: { status: string; movieId: string | null }) =>
			`${title.status}:${title.movieId}`;
		const planned = new Map(
			items.map((item) => [item.titleId, matchOf(item.title)]),
		);
		const selected = new Set(
			(
				await this.prisma.letterboxdTransferItem.findMany({
					where: { transferId: transfer.id, ...where },
					select: { id: true },
				})
			).map((item) => item.id),
		);
		const groups = new Map<string, string[]>();
		for (const item of items) {
			if (!selected.has(item.id)) continue;
			const planned = plan.get(item.id) ?? { outcome: "excluded" as const };
			const key = JSON.stringify([planned.outcome, planned.reason ?? null]);
			const group = groups.get(key);
			if (group) group.push(item.id);
			else groups.set(key, [item.id]);
		}
		const watchesBeforeRun = await this.countItems(transfer.id, WRITTEN_WATCH);
		await this.prisma.$transaction(
			async (tx) => {
				// Only the transfer the User looked at, in the state they saw it,
				// starts writing: a second confirmation or a replaced upload loses.
				const started = await tx.letterboxdTransfer.updateMany({
					where: { id: transfer.id, status: transfer.status },
					data: {
						status: "transferring",
						options: { ...options, watchesBeforeRun },
						nextRunAt: dbNow(),
						lastError: null,
						completedAt: null,
					},
				});
				if (!started.count) throw changed();
				// A match saved after the plan above was made is not what the
				// User confirmed; with the row held, none can follow this check.
				const titles = await tx.letterboxdTransferTitle.findMany({
					where: { transferId: transfer.id },
					select: { id: true, status: true, movieId: true },
				});
				if (
					titles.some(
						(title) =>
							planned.has(title.id) && planned.get(title.id) !== matchOf(title),
					)
				)
					throw changed();
				for (const [key, ids] of groups) {
					const [outcome, reason] = JSON.parse(key) as [string, string | null];
					await tx.letterboxdTransferItem.updateMany({
						where: { id: { in: ids } },
						data: { outcome, reason },
					});
				}
			},
			{ timeout: 60_000 },
		);
	}

	/** The User's explicit go-ahead; nothing is written before this. */
	async confirm(userDid: string, transferId: string, options: TransferOptions) {
		const transfer = await this.require(userDid, "ready");
		// The preview on screen may be of an export that was since replaced.
		if (transfer.id !== transferId)
			throw new ConflictException(
				"This export was replaced by another upload. Review it again.",
			);
		await this.freeze(transfer, options);
		this.kick();
		return this.summary(userDid);
	}

	/** Runs failed rows again, and rows whose film has been matched since. */
	async retry(userDid: string) {
		const transfer = await this.require(userDid, "completed");
		await this.freeze(transfer, this.options(transfer), {
			outcome: { in: ["failed", "unresolved"] },
		});
		this.kick();
		return this.summary(userDid);
	}

	async tick() {
		if (this.running) return;
		this.running = true;
		try {
			const now = dbNow();
			const due = await this.prisma.letterboxdTransfer.findFirst({
				where: {
					status: { in: ["matching", "transferring"] },
					nextRunAt: { lte: now },
					OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
				},
				orderBy: { nextRunAt: "asc" },
			});
			if (!due) return;
			const leaseUntil = dbDateFromNow(LEASE_MS);
			const claimed = await this.prisma.letterboxdTransfer.updateMany({
				where: {
					id: due.id,
					status: due.status,
					OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
				},
				data: { leaseUntil },
			});
			if (!claimed.count) return;
			let pause: { message: string; seconds: number } | null = null;
			try {
				pause =
					due.status === "matching"
						? await this.match(due, leaseUntil)
						: await this.accountWrites.run(due.userDid, () =>
								this.transfer(due, leaseUntil),
							);
			} catch (error) {
				this.logger.error(
					`Letterboxd transfer ${due.id} run failed`,
					error instanceof Error ? error.stack : String(error),
				);
				pause = {
					message: "Something went wrong. The transfer will try again.",
					seconds: 60,
				};
			}
			// The User may have discarded the transfer while it ran. Moving
			// nextRunAt on every run lets other Users' transfers take their turn.
			await this.prisma.letterboxdTransfer.updateMany({
				where: { id: due.id, leaseUntil },
				data: {
					leaseUntil: null,
					lastError: pause?.message ?? null,
					nextRunAt: dbDateFromNow((pause?.seconds ?? 0) * 1000),
				},
			});
		} finally {
			this.running = false;
		}
	}

	private async match(transfer: LetterboxdTransfer, leaseUntil: Date) {
		// Stops well inside the lease, so a slow TMDB never leaves two workers
		// on one transfer.
		const deadline = nowMs() + RUN_MS;
		const titles = await this.prisma.letterboxdTransferTitle.findMany({
			where: { transferId: transfer.id, status: "pending" },
			take: MATCH_BATCH,
		});
		let done = 0;
		let stalled = false;
		for (; done < titles.length && nowMs() < deadline && !stalled; done += 4)
			await Promise.all(
				titles.slice(done, done + 4).map(async (title) => {
					// TMDB's own timeout ends at the response headers; a body that
					// stalls would otherwise hold every transfer up. The title stays
					// pending and is looked up again on a later run.
					const movieId = await Promise.race([
						this.findMovie(title.name, title.year),
						new Promise<undefined>((resolve) =>
							setTimeout(() => resolve(undefined), MATCH_TIMEOUT_MS).unref(),
						),
					]);
					if (movieId === undefined) {
						stalled = true;
						return;
					}
					// Still pending: never over a match the User chose meanwhile.
					await this.prisma.letterboxdTransferTitle.updateMany({
						where: { id: title.id, status: "pending" },
						data: movieId
							? { status: "matched", movieId }
							: { status: "unresolved" },
					});
				}),
			);
		if (stalled)
			return {
				message: "Looking films up is slow right now. It continues on its own.",
				seconds: 30,
			};
		if (done >= titles.length && titles.length < MATCH_BATCH)
			await this.prisma.letterboxdTransfer.updateMany({
				where: { id: transfer.id, status: "matching", leaseUntil },
				data: { status: "ready" },
			});
		return null;
	}

	private async findMovie(name: string, year: number) {
		const search = async (withYear?: number) =>
			(await this.movies.searchMovies(name, 1, withYear)).results;
		if (!year) return matchTitle(await search(), name, year);
		// Only an exact year settles it from the year's own results. A film a
		// year off is weighed against everything either search found, so two
		// candidates on different sides of the year leave the title unresolved.
		const inYear = await search(year);
		const movieId = matchTitle(inYear, name, year, 0);
		if (movieId) return movieId;
		const all = new Map(
			[...inYear, ...(await search())].map((movie) => [movie.id, movie]),
		);
		return matchTitle([...all.values()], name, year);
	}

	private async transfer(transfer: LetterboxdTransfer, leaseUntil: Date) {
		const deadline = nowMs() + RUN_MS;
		const options = this.options(transfer);
		const user = await this.prisma.user.findUniqueOrThrow({
			where: { did: transfer.userDid },
			select: { timezone: true },
		});
		const parseWatchDate = createWatchDateParser(user.timezone);
		let session: ATSession;
		try {
			session = (await syncPdsSession(
				this.auth,
				transfer.userDid,
			)) as unknown as ATSession;
		} catch (error) {
			return this.pause(error) ?? this.rethrow(error);
		}
		while (nowMs() < deadline) {
			const item = await this.prisma.letterboxdTransferItem.findFirst({
				where: { transferId: transfer.id, outcome: "pending" },
				orderBy: { position: "asc" },
				include: { title: true },
			});
			if (!item) {
				const completedAt = dbNow();
				const completed = await this.prisma.letterboxdTransfer.updateMany({
					where: { id: transfer.id, status: "transferring", leaseUntil },
					data: { status: "completed", completedAt },
				});
				if (completed.count) {
					const [watches, failed] = await Promise.all([
						this.countItems(transfer.id, WRITTEN_WATCH),
						this.countItems(transfer.id, { outcome: "failed" }),
					]);
					const before = this.storedOptions(transfer).watchesBeforeRun ?? 0;
					captureProductEvent(
						this.config,
						transfer.userDid,
						"letterboxd_transfer_completed",
						{ watches_imported: watches - before, failed_count: failed },
						`letterboxd_transfer_completed:${transfer.id}:${completedAt.getTime()}`,
						completedAt,
					);
				}
				return null;
			}
			let result: { outcome: Outcome; reason?: string };
			try {
				result = await this.write(transfer.userDid, session, item, {
					...options,
					parseWatchDate,
				});
			} catch (error) {
				const pause = this.pause(error);
				if (pause) return pause;
				this.logger.warn(
					`Letterboxd transfer item ${item.id} failed: ${error instanceof Error ? error.message : String(error)}`,
				);
				const failure = integrationFailure(error);
				result = {
					outcome: "failed",
					reason:
						failure instanceof IntegrationError ||
						failure instanceof HttpException
							? failure.message
							: "Could not be written. Retry the transfer.",
				};
			}
			// A run that outlived its lease has been taken over; it records nothing
			// more and stops. Nor does one whose transfer was discarded meanwhile.
			const updated = await this.prisma.letterboxdTransferItem.updateMany({
				where: { id: item.id, transfer: { leaseUntil } },
				data: { outcome: result.outcome, reason: result.reason ?? null },
			});
			if (!updated.count) return null;
		}
		return null;
	}

	private rethrow(error: unknown): never {
		throw error;
	}

	/** Rate limits and a lost sign-in stop the run without failing a row. */
	private pause(error: unknown) {
		const failure = integrationFailure(error);
		if (!(failure instanceof IntegrationError)) return null;
		if (failure.status === 401)
			return {
				message: "Sign in to Opnshelf again to continue the transfer.",
				seconds: 300,
			};
		if (
			failure instanceof IntegrationUnavailable ||
			failure.status === 429 ||
			failure.status >= 500
		)
			return {
				message:
					failure.status === 429
						? "Your repository limits how many records can be written per hour. The transfer continues on its own."
						: failure.message,
				seconds: Math.max(failure.retrySeconds, 30),
			};
		return null;
	}

	private async write(
		userDid: string,
		session: ATSession,
		item: ItemWithTitle,
		options: TransferOptions & {
			parseWatchDate: ReturnType<typeof createWatchDateParser>;
		},
	): Promise<{ outcome: Outcome; reason?: string }> {
		const movieId = item.title.movieId;
		if (!movieId)
			return { outcome: "unresolved", reason: "No match chosen yet." };
		const kind = item.kind as TransferKind;
		const data = item.data as ItemData;
		const rkey = transferRkey(userDid, kind, item.sourceKey);
		const done = { outcome: "transferred" as const };
		const already = {
			outcome: "existing" as const,
			reason: "Already transferred.",
		};
		// The record of an earlier run is kept as it is, also when the film was
		// matched differently since: a retry does not move it.
		const elsewhere = {
			outcome: "existing" as const,
			reason:
				"Already transferred for the film matched earlier. Changing the match does not move it.",
		};
		if (kind === "watch") {
			if (
				await this.prisma.trackedMovie.findUnique({
					where: { userDid_rkey: { userDid, rkey } },
					select: { id: true },
				})
			)
				return { outcome: "existing", reason: "Already transferred." };
			// A diary date has no time: it is kept as that calendar day where the
			// User lives. A film that was only marked watched gets No date.
			let created = true;
			let recorded = movieId;
			const watchedAt = data.watchedDate
				? (options.parseWatchDate(`${data.watchedDate}T00:00:00Z`)?.value ??
					null)
				: null;
			await this.watchPrivacy.write(
				userDid,
				(visibility, signal) =>
					watchOperation.run({ did: userDid, visibility, signal }, async () => {
						const { record, collection } = this.movies.buildMovieWatchRecord(
							movieId,
							watchedAt,
							rkey,
						);
						const saved = await this.createAt(
							createWatchAgent(session),
							userDid,
							collection,
							rkey,
							record,
						);
						created = saved.created;
						recorded = saved.record.movieId;
						await this.movies
							.indexTrackedMovie(
								saved.uri,
								saved.cid,
								rkey,
								userDid,
								saved.record.movieId,
								saved.record.watchedAt,
							)
							.catch(async (error) => {
								// The firehose can index the new record in the same moment and
								// win the insert. Its row is kept as it is: it may already
								// carry a later correction (ADR 0042).
								const indexed =
									(error as { code?: unknown } | null)?.code === "P2002" &&
									(await this.prisma.trackedMovie.findUnique({
										where: { userDid_rkey: { userDid, rkey } },
										select: { id: true },
									}));
								if (!indexed) throw error;
							});
					}),
				"letterboxd-transfer.watch",
			);
			if (created) return done;
			return recorded === movieId ? already : elsewhere;
		}
		if (kind === "rating") {
			// Checked again at the moment of writing: a Rating given on Opnshelf
			// since the preview is never replaced without having been shown.
			const current = await this.prisma.rating.findFirst({
				where: { userDid, mediaType: "movie", mediaId: movieId },
				select: { rating: true },
			});
			if (current?.rating === data.rating)
				return { outcome: "existing", reason: "Same Rating on Opnshelf." };
			if (current && item.choice !== "letterboxd")
				return {
					outcome: "conflict",
					reason: "Opnshelf has a different Rating, which was kept.",
				};
			await this.ratings.setRating(userDid, session, {
				mediaType: "movie",
				mediaId: movieId,
				rating: data.rating ?? 0,
			});
			return done;
		}
		if (kind === "review") {
			// The Letterboxd date keeps old Reviews out of today's Activity. The
			// film title stands in for a Review title, which Letterboxd lacks and
			// which must stay spoiler-free.
			// Letterboxd dates its log on New Zealand time, a day ahead of much of
			// the world, so the date is never allowed to land in the future.
			const logged = epochMs(`${data.loggedDate}T00:00:00.000Z`);
			const createdAt = dbDateFromMs(
				Number.isFinite(logged) ? Math.min(logged, nowMs()) : nowMs(),
			).toISOString();
			const record = reviewSchema.build({
				mediaType: "movie",
				mediaId: movieId,
				title: item.title.name.slice(0, 300),
				content: data.review ?? "",
				spoiler: options.reviewSpoilers || undefined,
				createdAt: createdAt as ReviewRecord["createdAt"],
				updatedAt: createdAt as ReviewRecord["createdAt"],
			});
			const saved = await this.createAt(
				new Agent(session as unknown as ConstructorParameters<typeof Agent>[0]),
				userDid,
				REVIEW_COLLECTION,
				rkey,
				record,
			);
			// Written directly: a transfer never mirrors to a blog or cross-posts.
			// The firehose may index the record first and would default the row to
			// mirroring, so the opt-out is set whichever of the two got there first.
			const fields = {
				cid: saved.cid,
				uri: saved.uri,
				mediaType: "movie" as const,
				// The film the record names: a Review read back from an earlier run
				// may predate a changed match, and the index follows the repository.
				mediaId: saved.record.mediaId,
				title: saved.record.title,
				markdown: saved.record.content,
				spoiler: saved.record.spoiler ?? false,
				mirrorToBlog: false,
			};
			await this.prisma.review.upsert({
				where: { userDid_rkey: { userDid, rkey } },
				create: {
					...fields,
					userDid,
					rkey,
					createdAt: dbDateOf(saved.record.createdAt),
				},
				update: fields,
			});
			if (saved.created) return done;
			return saved.record.mediaId === movieId ? already : elsewhere;
		}
		const list =
			kind === "watchlist"
				? await this.prisma.list.findFirst({
						where: { userDid, isDefault: true, slug: "watchlist" },
					})
				: await this.list(userDid, session, data);
		if (!list)
			return {
				outcome: "failed",
				reason:
					"Your watchlist is not set up yet. Open Lists once, then retry.",
			};
		await this.contentPrivacy.write(
			userDid,
			"lists",
			list.rkey,
			() =>
				this.lists.addToList(userDid, session, list.slug, {
					mediaType: "movie",
					mediaId: movieId,
					...(data.notes ? { notes: data.notes } : {}),
				}),
			"letterboxd-transfer.list",
		);
		return done;
	}

	/**
	 * Creates the record at its key. One that is already there is read back and
	 * never replaced (ADR 0042): it is this row from an earlier run whose index
	 * write was lost, possibly corrected by the User since. The key is looked up
	 * first because the PDS does not refuse a create-only write on its own.
	 */
	private async createAt<T extends object>(
		agent: WatchAgent,
		repo: string,
		collection: string,
		rkey: string,
		record: T,
	): Promise<{ uri: string; cid: string; record: T; created: boolean }> {
		try {
			const { data } = await agent.com.atproto.repo.getRecord({
				repo,
				collection,
				rkey,
			});
			if (data.cid)
				return {
					uri: data.uri,
					cid: data.cid,
					record: data.value as T,
					created: false,
				};
		} catch (error) {
			if (
				!isAtprotoRecordMissingError(error) &&
				(error as { code?: unknown } | null)?.code !== "RecordNotFound"
			)
				throw error;
		}
		const { data } = await agent.com.atproto.repo.putRecord({
			repo,
			collection,
			rkey,
			record: record as Record<string, unknown>,
			validate: false,
		});
		return { uri: data.uri, cid: data.cid, record, created: true };
	}

	/** A List with the same name is reused, so a retry never creates a second. */
	private async list(userDid: string, session: ATSession, data: ItemData) {
		const name = data.listName ?? "";
		const existing = await this.prisma.list.findFirst({
			where: {
				userDid,
				isDefault: false,
				name: { equals: name, mode: "insensitive" },
			},
		});
		if (existing) return existing;
		return this.lists.createList(userDid, session, {
			name,
			...(data.listDescription ? { description: data.listDescription } : {}),
		});
	}
}
