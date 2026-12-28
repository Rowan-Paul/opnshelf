import { captureProductEvent } from "../analytics/capture";
import { BackendEnv } from "../config/env.schema";
import {
	ConflictException,
	ForbiddenException,
	Injectable,
	Logger,
	Inject,
	NotFoundException,
	ServiceUnavailableException,
} from "@nestjs/common";
import { AUTH_SERVICE } from "../auth/auth.tokens";
import type { AuthService } from "../auth/auth.service";
import { includesWatchSpaceGrant } from "../auth/oauth-scopes";
import { PrismaService } from "../prisma/prisma.service";
import type { PrivacyScope } from "../generated/client";
import { WatchAccountLock } from "./watch-account-lock";
import {
	WatchMigrationPds,
	WatchMigrationPdsError,
} from "./watch-migration-pds";
import { nextContentSync } from "./next-sync";
import { requireWatchSession } from "./watch-operation";
import {
	ContentPrivacyCoordinator,
	visibility,
	type ContentCategory,
} from "./content-privacy-coordinator";
import { ContentPrivacyJournal } from "./content-privacy-journal";
import {
	ContentPrivacyProjection,
	type ContentSnapshot,
} from "./content-privacy-projection";
import {
	PRIVACY_COLLECTIONS,
	privacyRepositoryConfig,
	type PrivacyCollection,
	type PrivacyVisibility,
} from "./privacy-category";
import { WatchMigrationConflict } from "./watch-record-migration";
import {
	CONTENT_BATCH_SIZE,
	ContentPrivacyHints,
	inContentScope,
	isRateLimited,
	listRkeyOf,
	moveContentBatch,
} from "./content-privacy-batch";
import { ContentPrivacyThrottle } from "./content-privacy-throttle";
import { dbNow } from "../common/time";

function categoryOf(state: Pick<PrivacyScope, "category">): ContentCategory {
	if (
		state.category !== "library" &&
		state.category !== "notes" &&
		state.category !== "lists"
	)
		throw new Error("Invalid privacy category");
	return state.category;
}
function sameSnapshot(a: ContentSnapshot, b: ContentSnapshot) {
	const cids = new Map(a.map((r) => [`${r.collection}/${r.rkey}`, r.cid]));
	return (
		a.length === b.length &&
		b.every((r) => cids.get(`${r.collection}/${r.rkey}`) === r.cid)
	);
}
function assertUnique(
	records: readonly Pick<ContentSnapshot[number], "collection" | "rkey">[],
) {
	if (
		new Set(records.map((r) => `${r.collection}/${r.rkey}`)).size !==
		records.length
	)
		throw new Error("Duplicate PDS record");
}
function busy(error: unknown) {
	return (
		error instanceof ConflictException ||
		error instanceof ServiceUnavailableException
	);
}
@Injectable()
export class ContentPrivacyService {
	private readonly logger = new Logger(ContentPrivacyService.name);
	private readonly hints: ContentPrivacyHints;
	private readonly throttle: ContentPrivacyThrottle;
	constructor(
		private readonly prisma: PrismaService,
		private readonly coordinator: ContentPrivacyCoordinator,
		private readonly locks: WatchAccountLock,
		private readonly projection: ContentPrivacyProjection,
		@Inject(AUTH_SERVICE) private readonly auth: Pick<AuthService, "restore">,
		private readonly config: BackendEnv,
	) {
		this.hints = new ContentPrivacyHints(prisma);
		this.throttle = new ContentPrivacyThrottle(prisma);
	}
	private repository(
		did: string,
		session: unknown,
		category: ContentCategory,
		listRkey?: string,
		signal?: AbortSignal,
	) {
		return new WatchMigrationPds(
			did,
			requireWatchSession(session),
			signal,
			privacyRepositoryConfig(category, listRkey),
		);
	}
	async start(
		did: string,
		session: unknown,
		category: ContentCategory,
		target: PrivacyVisibility,
		confirmed: boolean,
		listRkey?: string,
	) {
		const pds = await this.authorizeChange(
			did,
			session,
			category,
			target,
			listRkey,
		);
		if (!pds) return this.coordinator.scope(did, category, listRkey);
		const total = (
			await this.snapshot(
				pds,
				{ category, listRkey: listRkey ?? null },
				target === "public",
			)
		).length;
		return this.coordinator.start(
			did,
			category,
			target,
			confirmed,
			listRkey,
			total,
		);
	}
	async startAllLists(
		did: string,
		session: unknown,
		target: PrivacyVisibility,
		confirmed: boolean,
	) {
		const lists = await this.prisma.list.findMany({
			where: { userDid: did },
			select: { rkey: true },
		});
		const totals: Record<string, number | undefined> = {};
		const publicLists: string[] = [];
		let publicPds: WatchMigrationPds | undefined;
		for (const { rkey } of lists) {
			const pds = await this.authorizeChange(
				did,
				session,
				"lists",
				target,
				rkey,
			);
			if (!pds) continue;
			if (target === "public") {
				// Every private List has its own Space, so there is nothing to share.
				totals[rkey] = (
					await this.snapshot(pds, { category: "lists", listRkey: rkey }, true)
				).length;
			} else {
				publicLists.push(rkey);
				publicPds = pds;
			}
		}
		if (publicPds)
			Object.assign(
				totals,
				await this.countPublicLists(publicPds, publicLists),
			);
		if (
			target === "private" &&
			!includesWatchSpaceGrant(
				(await requireWatchSession(session).getTokenInfo()).scope,
				privacyRepositoryConfig("lists", "new").scope,
				did,
			)
		) {
			throw new ForbiddenException(
				"Authorize Private data access before continuing.",
			);
		}
		return this.coordinator.startAllLists(
			did,
			lists.map((list) => list.rkey),
			target,
			confirmed,
			totals,
		);
	}
	/** Checks that this change may start. Returns nothing when there is no change. */
	private async authorizeChange(
		did: string,
		session: unknown,
		category: ContentCategory,
		target: PrivacyVisibility,
		listRkey?: string,
	) {
		const current = await this.coordinator.scope(did, category, listRkey);
		if (
			!current?.targetVisibility &&
			(current?.visibility ?? "public") === target
		)
			return undefined;
		const config = privacyRepositoryConfig(category, listRkey);
		if (
			!includesWatchSpaceGrant(
				(await requireWatchSession(session).getTokenInfo()).scope,
				config.scope,
				did,
			)
		)
			throw new ForbiddenException(
				"Authorize Private data access before continuing.",
			);
		if (
			category === "lists" &&
			!(await this.prisma.list.findUnique({
				where: { userDid_rkey: { userDid: did, rkey: listRkey! } },
				select: { id: true },
			}))
		)
			throw new NotFoundException("List not found");
		const pds = this.repository(did, session, category, listRkey);
		try {
			await pds.assertExistingPrivate();
		} catch (error) {
			if (
				!(
					target === "private" &&
					error instanceof WatchMigrationPdsError &&
					error.code === "SpaceNotFound"
				)
			)
				throw error;
		}
		return pds;
	}
	/** Public Lists share one repository, so one read counts them all. The counts
	 * only seed the progress total: runMigration reads the repository again for
	 * each List and never moves or skips a record because of this read. */
	private async countPublicLists(
		pds: WatchMigrationPds,
		listRkeys: readonly string[],
	): Promise<Record<string, number>> {
		const records = new Map<
			unknown,
			Pick<ContentSnapshot[number], "collection" | "rkey">[]
		>(listRkeys.map((rkey) => [rkey, []]));
		for (const collection of PRIVACY_COLLECTIONS.lists)
			for await (const page of this.pages(pds, collection, false))
				for (const record of page)
					records
						.get(listRkeyOf(record))
						?.push({ collection, rkey: record.rkey });
		return Object.fromEntries(
			listRkeys.map((rkey) => {
				const found = records.get(rkey) ?? [];
				assertUnique(found);
				return [rkey, found.length];
			}),
		);
	}
	private async *pages(
		pds: WatchMigrationPds,
		collection: PrivacyCollection,
		privateRepo: boolean,
	) {
		let cursor: string | undefined;
		const cursors = new Set<string>();
		do {
			const page = await pds.list(collection, privateRepo, cursor);
			yield page.records;
			cursor = page.cursor;
			if (cursor && cursors.has(cursor))
				throw new Error("PDS repeated a cursor");
			if (cursor) cursors.add(cursor);
		} while (cursor);
	}
	private async snapshot(
		pds: WatchMigrationPds,
		state: Pick<PrivacyScope, "category" | "listRkey">,
		privateRepo: boolean,
	): Promise<ContentSnapshot> {
		const records: ContentSnapshot = [];
		for (const collection of privacyRepositoryConfig(
			categoryOf(state),
			state.listRkey ?? undefined,
		).collections)
			for await (const page of this.pages(pds, collection, privateRepo))
				for (const record of page)
					if (inContentScope(state, record)) records.push(record);
		assertUnique(records);
		return records;
	}
	async runMigration(id: string) {
		const initial = await this.prisma.privacyScope.findUniqueOrThrow({
			where: { id },
		});
		return this.locks.run(
			initial.userDid,
			async (lockSignal) => {
				await this.coordinator.assertAccount(initial.userDid);
				const state = await this.prisma.privacyScope.findUniqueOrThrow({
					where: { id },
				});
				if (
					!state.migrationId ||
					!state.targetVisibility ||
					!["queued", "running"].includes(state.status ?? "")
				)
					return;
				const generation = state.migrationId,
					target = visibility(state.targetVisibility);
				const signal = AbortSignal.any([
					lockSignal,
					AbortSignal.timeout(120000),
				]);
				await this.prisma.privacyScope.update({
					where: { id },
					data: { status: "running" },
				});
				const copiedBefore = await this.copied(id, generation);
				try {
					const pds = this.repository(
						state.userDid,
						await this.auth.restore(state.userDid),
						categoryOf(state),
						state.listRkey ?? undefined,
						signal,
					);
					if (target === "private") await pds.assertPrivate();
					else await pds.assertExistingPrivate();
					const journal = new ContentPrivacyJournal(
						this.prisma,
						id,
						generation,
						state.userDid,
						target,
					);
					const limited = await this.throttle.limited(state.userDid);
					// The start request counted the records. Without that total, read
					// everything so progress stays honest.
					if (state.totalRecords !== null) {
						const refs = await this.hints.next(
							state,
							generation,
							async (ref) =>
								!!(await (target === "private"
									? pds.readPublic(ref)
									: pds.readPrivate(ref))),
						);
						const absent = await moveContentBatch(
							refs,
							state,
							target,
							pds,
							journal,
							limited,
						);
						this.hints.markAbsent(generation, absent);
						signal.throwIfAborted();
						if (absent.length < refs.length) {
							await this.requeue(id, generation, state.totalRecords);
							this.hints.settle(generation);
							await this.throttle.succeeded(
								state.userDid,
								pds.lowBudgetSeconds,
							);
							return;
						}
					}
					// No hint is left, or none was right. Read the complete source: this
					// finds records Opnshelf does not know and is what proves it is empty.
					const sources = await this.snapshot(pds, state, target === "public");
					// A verified copy can still be in the source after an interrupted deletion.
					// Count the union so retries do not inflate the denominator.
					const copied = await this.prisma.privacyCopy.findMany({
						where: { scopeId: id, migrationId: generation },
						select: { collection: true, rkey: true },
					});
					const totalRecords = new Set(
						[...sources, ...copied].map(
							(record) => `${record.collection}/${record.rkey}`,
						),
					).size;
					await this.prisma.privacyScope.update({
						where: { id, migrationId: generation },
						data: { totalRecords },
					});
					if (sources.length) {
						const refs = sources.map(({ collection, rkey }) => ({
							collection,
							rkey,
						}));
						this.hints.remember(generation, refs);
						await moveContentBatch(
							refs.slice(0, CONTENT_BATCH_SIZE),
							state,
							target,
							pds,
							journal,
							limited,
						);
						signal.throwIfAborted();
						await this.requeue(id, generation, totalRecords);
						this.hints.settle(generation);
						await this.throttle.succeeded(state.userDid, pds.lowBudgetSeconds);
						return;
					}
					const destination = await this.snapshot(
						pds,
						state,
						target === "private",
					);
					const receipts = await this.prisma.privacyCopy.findMany({
						where: { scopeId: id, migrationId: generation },
					});
					const cids = new Map(
						destination.map((r) => [`${r.collection}/${r.rkey}`, r.cid]),
					);
					if (
						receipts.some(
							(r) => cids.get(`${r.collection}/${r.rkey}`) !== r.cid,
						)
					)
						throw new WatchMigrationConflict();
					await this.projection.index(state.userDid, destination, signal);
					if (
						!sameSnapshot(
							destination,
							await this.snapshot(pds, state, target === "private"),
						) ||
						(await this.snapshot(pds, state, target === "public")).length
					)
						throw new WatchMigrationConflict();
					await pds.assertExistingPrivate();
					signal.throwIfAborted();
					await this.prisma.$transaction(async (tx) => {
						await this.projection.reconcile(
							tx,
							state.userDid,
							categoryOf(state),
							destination,
							state.listRkey,
						);
						await tx.privacyCopy.deleteMany({
							where: { scopeId: id, migrationId: generation },
						});
						await tx.privacyScope.update({
							where: { id, migrationId: generation },
							data: {
								visibility: target,
								targetVisibility: null,
								totalRecords: null,
								migrationId: null,
								status: null,
								error: null,
								syncedAt: dbNow(),
								syncAttemptedAt: dbNow(),
							},
						});
					});
					captureProductEvent(
						this.config,
						state.userDid,
						"data_visibility_change_completed",
						{ category: state.category, visibility: target },
					);
					this.hints.finish(generation);
					if (
						!(await this.prisma.privacyScope.count({
							where: {
								userDid: state.userDid,
								status: { in: ["queued", "running"] },
							},
						}))
					)
						await this.throttle.clear(state.userDid);
				} catch (error) {
					this.hints.interrupt(generation);
					// Nothing is wrong with the records when the PDS limits requests:
					// resume by itself, and leave them queued instead of stopping.
					const resumes =
						isRateLimited(error) &&
						(await this.throttle.refused(
							state.userDid,
							error.retrySeconds ?? 300,
							(await this.copied(id, generation)) > copiedBefore,
						));
					if (resumes)
						await this.prisma.privacyScope.updateMany({
							where: { id, migrationId: generation },
							data: { status: "queued" },
						});
					else if (isRateLimited(error)) {
						this.hints.finish(generation);
						await this.stopRefused(state.userDid);
						this.reportFailure(state, "rate_limited");
					} else if (!busy(error)) {
						// The User may never retry, so do not keep the hints in memory.
						this.hints.finish(generation);
						await this.prisma.privacyScope.updateMany({
							where: { id, migrationId: generation },
							data: {
								status: "failed",
								error:
									error instanceof WatchMigrationConflict
										? "Records changed in another app. Resolve the conflicting records, then resume."
										: "This privacy change stopped. Retry to continue; recovery copies were retained.",
							},
						});
						this.reportFailure(
							state,
							error instanceof WatchMigrationConflict ? "conflict" : "error",
						);
					}
					throw error;
				}
			},
			{
				mode: "write",
				scope: "content",
				operationName: "content-privacy.service.runMigration",
			},
		);
	}
	private reportFailure(
		state: Pick<PrivacyScope, "userDid" | "category">,
		reason: "rate_limited" | "conflict" | "error",
	) {
		captureProductEvent(
			this.config,
			state.userDid,
			"data_visibility_change_failed",
			{ category: state.category, reason },
		);
	}
	private copied(scopeId: string, migrationId: string) {
		return this.prisma.privacyCopy.count({ where: { scopeId, migrationId } });
	}
	/** The PDS refuses the account, not one category, so stop all its moves and
	 * let the User decide when to continue. */
	private async stopRefused(did: string) {
		await this.prisma.privacyScope.updateMany({
			where: { userDid: did, status: { in: ["queued", "running"] } },
			data: {
				status: "failed",
				error:
					"Your repository keeps refusing requests. Retry later to continue; recovery copies were retained.",
			},
		});
		await this.throttle.clear(did);
	}
	private async requeue(id: string, migrationId: string, total: number) {
		// A record created after the count must not show as more copied than total.
		const copied = await this.copied(id, migrationId);
		await this.prisma.privacyScope.update({
			where: { id },
			data: { status: "queued", totalRecords: Math.max(total, copied) },
		});
	}
	async sync(id: string) {
		const initial = await this.prisma.privacyScope.findUniqueOrThrow({
			where: { id },
		});
		return this.locks.run(
			initial.userDid,
			async (lockSignal) => {
				await this.coordinator.assertAccount(initial.userDid);
				const state = await this.prisma.privacyScope.findUniqueOrThrow({
					where: { id },
				});
				if (state.targetVisibility)
					throw new ConflictException("Privacy change in progress");
				const signal = AbortSignal.any([
					lockSignal,
					AbortSignal.timeout(120000),
				]);
				const pds = this.repository(
					state.userDid,
					await this.auth.restore(state.userDid),
					categoryOf(state),
					state.listRkey ?? undefined,
					signal,
				);
				if (state.visibility === "private") await pds.assertExistingPrivate();
				const records = await this.snapshot(
					pds,
					state,
					state.visibility === "private",
				);
				await this.projection.index(state.userDid, records, signal);
				if (state.visibility === "private") await pds.assertExistingPrivate();
				signal.throwIfAborted();
				await this.prisma.$transaction(async (tx) => {
					await this.projection.reconcile(
						tx,
						state.userDid,
						categoryOf(state),
						records,
						state.listRkey,
					);
					await tx.privacyScope.update({
						where: { id },
						data: {
							syncedAt: dbNow(),
							syncAttemptedAt: dbNow(),
							error: null,
						},
					});
				});
			},
			{
				mode: "write",
				scope: "content",
				operationName: "content-privacy.service.sync",
			},
		);
	}
	async tick() {
		const migration = await this.prisma.privacyScope.findFirst({
			where: {
				status: { in: ["queued", "running"] },
				userDid: { notIn: await this.throttle.waitingAccounts() },
			},
			orderBy: { updatedAt: "asc" },
		});
		if (migration) {
			try {
				await this.runMigration(migration.id);
			} catch (error) {
				if (!busy(error) && !isRateLimited(error))
					this.logger.warn(
						"Content privacy operation failed; recovery remains available.",
					);
			}
		}
		const state = await nextContentSync(this.prisma);
		if (!state) return;
		try {
			await this.sync(state.id);
		} catch (error) {
			await this.prisma.privacyScope.updateMany({
				where: { id: state.id },
				data: {
					syncAttemptedAt: dbNow(),
					...(!busy(error)
						? {
								error:
									"Sync paused. Reauthorize Private data access and retry.",
							}
						: {}),
				},
			});
			if (!busy(error))
				this.logger.warn(
					"Content privacy operation failed; recovery remains available.",
				);
		}
	}
}
