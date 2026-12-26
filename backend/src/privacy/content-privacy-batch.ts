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

/** The List a List record or List Item belongs to. */
export function listRkeyOf(
	record: WatchReference & Pick<StoredWatch, "value">,
) {
	return record.collection === "xyz.opnshelf.list"
		? record.rkey
		: record.value.listRkey;
}

/** Every List shares one public repository, so a record only belongs to the
 * scope when the stored record says so. */
export function inContentScope(
	scope: Pick<PrivacyScope, "category" | "listRkey">,
	record: Parameters<typeof listRkeyOf>[0],
) {
	return scope.category !== "lists" || listRkeyOf(record) === scope.listRkey;
}

/** Names records to try next, so a run need not read the whole repository.
 * These are hints: the mover reads each record from the PDS, and only a
 * complete repository read may conclude that the source is empty. */
export class ContentPrivacyHints {
	/** Tried and not in the source, so a stale local row is tried once. */
	private readonly absent = new Map<string, Set<string>>();
	/** What the last complete read found, for records without a local row. */
	private readonly found = new Map<string, WatchReference[]>();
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
		const known = [
			...(await this.local(scope)),
			...(this.found.get(migrationId) ?? []),
		];
		const refs = [...new Map(known.map((ref) => [key(ref), ref])).values()]
			.filter((ref) => !tried.has(key(ref)))
			.slice(0, CONTENT_BATCH_SIZE);
		// Too few for a full batch: let a complete read fill it, so records that
		// Opnshelf does not know need no extra run.
		return refs.length === CONTENT_BATCH_SIZE ? refs : [];
	}
	markAbsent(migrationId: string, refs: WatchReference[]) {
		const absent = this.absent.get(migrationId) ?? new Set();
		for (const ref of refs) absent.add(key(ref));
		this.absent.set(migrationId, absent);
	}
	/** Remember a complete read, so the next runs need not repeat it. */
	remember(migrationId: string, refs: WatchReference[]) {
		this.found.set(migrationId, refs);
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
		this.found.delete(migrationId);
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
	limited = false,
): Promise<WatchReference[]> {
	// The scope decides only whether to start on a record. Once a copy may exist,
	// the mover must see what is in the source: an item that another app put in
	// another List meanwhile is a conflict, not a missing record.
	const started = new Set<string>();
	const scoped = (
		read: (ref: WatchReference) => Promise<StoredWatch | undefined>,
	) => {
		return async (ref: WatchReference) => {
			const record = await read(ref);
			if (!record || started.has(key(ref))) return record;
			started.add(key(ref));
			return inContentScope(scope, { ...ref, value: record.value }) ||
				(await journal.load(ref))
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
	// Each receipt is a transaction that locks the scope row. The app has three
	// database connections in total, so a batch uses one of them at a time.
	let lastReceipt: Promise<void> = Promise.resolve();
	const receipts: WatchMigrationJournal = {
		assertDirection: (direction) => journal.assertDirection(direction),
		load: (ref) => journal.load(ref),
		recordVerifiedCopy: (receipt) => {
			const write = lastReceipt.then(() => journal.recordVerifiedCopy(receipt));
			lastReceipt = write.catch(() => undefined);
			return write;
		},
	};
	const absent: WatchReference[] = [];
	const move = async (ref: WatchReference) => {
		const result = await (target === "private"
			? moveWatchToPrivate(ref, repository, receipts)
			: moveWatchToPublic(ref, repository, receipts));
		if (result === "missing") absent.push(ref);
	};
	// Readers of the public repository skip an item whose List they do not know
	// yet, so the List arrives before its items.
	const parents = refs.filter((ref) => ref.collection === "xyz.opnshelf.list");
	for (const ref of parents) await move(ref);
	const items = refs.filter((ref) => !parents.includes(ref));
	if (limited) await settleAll(oneByOne(items, move));
	else await settleAll(items.map(move));
	return absent;
}

/** Start each move after the previous one, and none after a refusal. Another
 * failure, such as a conflict, still does not stop the rest. */
function oneByOne(
	refs: WatchReference[],
	move: (ref: WatchReference) => Promise<void>,
) {
	let previous: Promise<void> = Promise.resolve();
	return refs.map((ref) => {
		previous = previous
			.catch((error: unknown) => {
				if (isRateLimited(error)) throw error;
			})
			.then(() => move(ref));
		return previous;
	});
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
