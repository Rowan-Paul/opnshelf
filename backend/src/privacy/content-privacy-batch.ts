import type { PrivacyScope } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import {
	moveWatchToPrivate,
	moveWatchToPublic,
	WatchMigrationConflict,
	type ReversibleWatchMigrationRepository,
	type StoredWatch,
	type WatchMigrationJournal,
	type WatchReference,
	type WatchVisibility,
} from "./watch-record-migration";
import { WatchMigrationPdsError } from "./watch-migration-pds";

/** ADR 0048: five records per run. */
export const CONTENT_BATCH_SIZE = 5;
type Scope = Pick<PrivacyScope, "id" | "userDid" | "category" | "listRkey">;
const key = (ref: WatchReference) => `${ref.collection}/${ref.rkey}`;

/** Every List shares one public repository, so a record only belongs to the
 * scope when the stored record says so. */
export function inContentScope(
	scope: Pick<PrivacyScope, "category" | "listRkey">,
	ref: WatchReference,
	value: Record<string, unknown>,
) {
	return (
		scope.category !== "lists" ||
		(ref.collection === "xyz.opnshelf.list"
			? ref.rkey === scope.listRkey
			: value.listRkey === scope.listRkey)
	);
}

/** Names records to try next, so a run need not read the whole repository.
 * These are hints: the mover reads each record from the PDS, and only a
 * complete repository read may conclude that the source is empty. */
export class ContentPrivacyHints {
	/** Tried and not in the source, so a stale local row is tried once. */
	private readonly absent = new Map<string, Set<string>>();
	/** Migrations whose previous run ended without error in this process. */
	private readonly settled = new Set<string>();
	constructor(private readonly prisma: PrismaService) {}

	async next(
		scope: Scope,
		migrationId: string,
		inSource: (ref: WatchReference) => Promise<boolean>,
	): Promise<WatchReference[]> {
		const where = { scopeId: scope.id, migrationId };
		if (!this.settled.has(migrationId)) {
			// An interrupted run can leave verified copies whose source still exists.
			// A run moves one batch and the next waits for all of it, so only the
			// newest receipts qualify. Finish them before adding new receipts.
			const newest = await this.prisma.privacyCopy.findMany({
				where,
				orderBy: { createdAt: "desc" },
				take: CONTENT_BATCH_SIZE,
				select: { collection: true, rkey: true },
			});
			const unfinished = await settleAll(
				(newest as WatchReference[]).map(async (ref) =>
					(await inSource(ref)) ? [ref] : [],
				),
			);
			if (unfinished.flat().length) return unfinished.flat();
		}
		const copied = await this.prisma.privacyCopy.findMany({
			where,
			select: { collection: true, rkey: true },
		});
		const tried = new Set([
			...(copied as WatchReference[]).map(key),
			...(this.absent.get(migrationId) ?? []),
		]);
		return (await this.local(scope))
			.filter((ref) => !tried.has(key(ref)))
			.slice(0, CONTENT_BATCH_SIZE);
	}
	markAbsent(migrationId: string, refs: WatchReference[]) {
		const absent = this.absent.get(migrationId) ?? new Set();
		for (const ref of refs) absent.add(key(ref));
		this.absent.set(migrationId, absent);
	}
	settle(migrationId: string) {
		this.settled.add(migrationId);
	}
	interrupt(migrationId: string) {
		this.settled.delete(migrationId);
	}
	finish(migrationId: string) {
		this.settled.delete(migrationId);
		this.absent.delete(migrationId);
	}
	private async local(scope: Scope): Promise<WatchReference[]> {
		const query = {
			where: { userDid: scope.userDid },
			select: { rkey: true },
			orderBy: { rkey: "asc" },
		} as const;
		if (scope.category === "library")
			return (await this.prisma.libraryItem.findMany(query)).map((row) => ({
				collection: "xyz.opnshelf.library.item",
				rkey: row.rkey,
			}));
		if (scope.category === "notes")
			return (await this.prisma.note.findMany(query)).map((row) => ({
				collection: "xyz.opnshelf.note",
				rkey: row.rkey,
			}));
		if (!scope.listRkey) throw new Error("Missing List scope");
		const items = await this.prisma.listItem.findMany({
			...query,
			where: { ...query.where, list: { rkey: scope.listRkey } },
		});
		return [
			{ collection: "xyz.opnshelf.list", rkey: scope.listRkey },
			...items.map((row) => ({
				collection: "xyz.opnshelf.list.item" as const,
				rkey: row.rkey,
			})),
		];
	}
}

/** Move one batch and return the records that were not in the source. Every
 * started move settles before this returns or throws, so none outlives the
 * account lock, and one failure does not stop or hide the others. */
export async function moveContentBatch(
	refs: WatchReference[],
	scope: Pick<PrivacyScope, "category" | "listRkey">,
	target: WatchVisibility,
	pds: ReversibleWatchMigrationRepository,
	journal: WatchMigrationJournal,
	oneAtATime = false,
): Promise<WatchReference[]> {
	const scoped = (
		read: (ref: WatchReference) => Promise<StoredWatch | undefined>,
	) => {
		return async (ref: WatchReference) => {
			const record = await read(ref);
			return record && inContentScope(scope, ref, record.value)
				? record
				: undefined;
		};
	};
	const readPublic = (ref: WatchReference) => pds.readPublic(ref);
	const readPrivate = (ref: WatchReference) => pds.readPrivate(ref);
	const repository: ReversibleWatchMigrationRepository = {
		assertPrivate: () => pds.assertPrivate(),
		assertExistingPrivate: () => pds.assertExistingPrivate(),
		readPublic: target === "private" ? scoped(readPublic) : readPublic,
		readPrivate: target === "public" ? scoped(readPrivate) : readPrivate,
		createPrivate: (ref, record) => pds.createPrivate(ref, record),
		createPublic: (ref, record) => pds.createPublic(ref, record),
		deletePublic: (ref, cid) => pds.deletePublic(ref, cid),
		deletePrivate: (ref, cid) => pds.deletePrivate(ref, cid),
	};
	const absent: WatchReference[] = [];
	const move = async (ref: WatchReference) => {
		const result = await (target === "private"
			? moveWatchToPrivate(ref, repository, journal)
			: moveWatchToPublic(ref, repository, journal));
		if (result === "missing") absent.push(ref);
	};
	// Readers of the public repository skip an item whose List they do not know
	// yet, so the List arrives before its items.
	const parents = refs.filter((ref) => ref.collection === "xyz.opnshelf.list");
	for (const ref of parents) await move(ref);
	const items = refs.filter((ref) => !parents.includes(ref));
	if (oneAtATime) for (const ref of items) await move(ref);
	else await settleAll(items.map(move));
	return absent;
}

/** Like Promise.all, but waits for every promise before it throws. */
async function settleAll<T>(work: Promise<T>[]): Promise<T[]> {
	const results = await Promise.allSettled(work);
	const errors = results.flatMap((result) =>
		result.status === "rejected" ? [result.reason as unknown] : [],
	);
	// Report what needs the User first; a throttled request resumes by itself.
	if (errors.length)
		throw (
			errors.find((error) => error instanceof WatchMigrationConflict) ??
			errors.find((error) => !isRateLimited(error)) ??
			errors[0]
		);
	return results.flatMap((result) =>
		result.status === "fulfilled" ? [result.value] : [],
	);
}

export function isRateLimited(error: unknown): error is WatchMigrationPdsError {
	return (
		error instanceof WatchMigrationPdsError &&
		error.code === "RateLimitExceeded"
	);
}
