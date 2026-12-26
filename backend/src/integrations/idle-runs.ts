import { createHash } from "node:crypto";
import type { IntegrationConnection } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { nowMs } from "../common/time";
import { SYNC_RECORD_TYPES, type SyncRecordTypes } from "./adapter";

/** A run reads the service again once its last read is this old. */
export const REMOTE_READ_MS = 15 * 60_000;

/** A connection without its two large JSON columns. */
export type ConnectionState = Omit<
	IntegrationConnection,
	"remoteSnapshot" | "remoteFeed"
>;

type SignatureRow = {
	movies: string;
	episodes: string;
	ratings: string;
	entries: string;
	unsettled: boolean;
	owner: string | null;
};

const recentlyRead = (readAt: number | undefined): readAt is number => {
	const age = readAt === undefined ? Number.NaN : nowMs() - readAt;
	return age >= 0 && age < REMOTE_READ_MS;
};

/**
 * Remembers which connections had nothing to do, so the next run can skip
 * reading every Watch, Rating and link again while none of them changed
 * (ADR 0052). It lives in memory: a restart only costs one complete run.
 */
export class IdleRuns {
	private readonly idle = new Map<
		string,
		{ signature: string; readAt: number }
	>();

	constructor(private readonly prisma: PrismaService) {}

	/**
	 * Identify everything in the database that a run of this connection reads.
	 * Null when that is not possible or something still needs a run. Take it before
	 * those reads: a change made during the run then differs from it next time.
	 *
	 * PostgreSQL gives every version of a row the ID of the transaction that wrote
	 * it (`xmin`), so an edit is seen whatever it does to `updatedAt`, also when it
	 * commits late. IDs repeat after 2^32 transactions; a signature is used for at
	 * most REMOTE_READ_MS.
	 */
	async signature(c: ConnectionState): Promise<string | null> {
		// Only Watches and Ratings are read from the database. The other record types
		// come from the User's repository, which no signature covers.
		const { watches: _w, ratings: _r, ...others } = SYNC_RECORD_TYPES;
		if (
			!c.initialised ||
			c.lastError ||
			c.remaining ||
			(Object.keys(others) as (keyof SyncRecordTypes)[]).some((type) => c[type])
		)
			return null;
		const [row] = await this.prisma.$queryRaw<SignatureRow[]>`
			SELECT
				(SELECT concat(count(*), ':', sum(hashtextextended(concat(id, ':', xmin), 0)))
					FROM "TrackedMovie" WHERE "userDid" = ${c.userDid} AND ${c.watches}::boolean) AS movies,
				(SELECT concat(count(*), ':', sum(hashtextextended(concat(id, ':', xmin), 0)))
					FROM "TrackedEpisode" WHERE "userDid" = ${c.userDid} AND ${c.watches}::boolean) AS episodes,
				(SELECT concat(count(*), ':', sum(hashtextextended(concat(id, ':', xmin), 0)))
					FROM "Rating" WHERE "userDid" = ${c.userDid} AND ${c.ratings}::boolean) AS ratings,
				entry.signature AS entries,
				entry.unsettled,
				(SELECT concat(u.xmin, ':', m.xmin, ':', (
						SELECT count(*) FROM "BackgroundJob" j
						WHERE j."userDid" = u.did AND j.type = 'account_deletion'
							AND j.status IN ('queued', 'running', 'waiting_retry')))
					FROM "User" u LEFT JOIN "WatchPrivacyMigration" m ON m."userDid" = u.did
					WHERE u.did = ${c.userDid}) AS owner
			FROM (
				SELECT concat(count(*), ':', sum(hashtextextended(concat(id, ':', xmin), 0))) AS signature,
					coalesce(bool_or(pending IS NOT NULL OR issue IS NOT NULL
						OR resolution IS NOT NULL OR ignored), false) AS unsettled
				FROM "IntegrationEntry" WHERE "connectionId" = ${c.id}
			) entry`;
		if (!row?.owner || row.unsettled) return null;
		// Everything except what a run itself writes, so a new setting counts too.
		const {
			nextRunAt: _nextRunAt,
			lastSuccessAt: _lastSuccessAt,
			leaseId: _leaseId,
			leaseUntil: _leaseUntil,
			remoteReadAt: _remoteReadAt,
			updatedAt: _updatedAt,
			...settings
		} = c;
		return createHash("sha256")
			.update(JSON.stringify([settings, row]))
			.digest("hex");
	}

	/** Whether nothing changed since a run that had nothing to do. */
	unchanged(c: ConnectionState, signature: string | null): boolean {
		const last = this.idle.get(c.id);
		return (
			last !== undefined &&
			last.signature === signature &&
			last.readAt === c.remoteReadAt?.getTime() &&
			recentlyRead(last.readAt)
		);
	}

	remember(id: string, signature: string, readAt: Date | null) {
		if (readAt) this.idle.set(id, { signature, readAt: readAt.getTime() });
	}

	forget(id: string) {
		this.idle.delete(id);
	}

	/** Drop what can no longer be used, such as disconnected connections. */
	prune() {
		for (const [id, { readAt }] of this.idle)
			if (!recentlyRead(readAt)) this.idle.delete(id);
	}
}
