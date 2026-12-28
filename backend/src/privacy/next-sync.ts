import { dbDateFromNow, dbNow } from "../common/time";
import { Prisma } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";

const SYNC_INTERVAL_MS = 60_000;

/** Background sync can only act for an account with a live OAuth session. The
 * others wait for reconnection (ADR 0047). They stay due for as long as they are
 * signed out, so the database skips them instead of returning them every tick. */
const connected = (did: Prisma.Sql) => Prisma.sql`EXISTS (
	SELECT 1 FROM "AuthSession"
	WHERE "userDid" = ${did} AND "kind" = 'oauth' AND "expiresAt" > ${dbNow()}
)`;

/** The connected account whose Watches have waited longest for a sync. */
export async function nextWatchSync(
	prisma: Pick<PrismaService, "$queryRaw">,
): Promise<{ did: string } | undefined> {
	const [owner] = await prisma.$queryRaw<{ did: string }[]>(Prisma.sql`
		SELECT u."did" FROM "User" u
		WHERE u."watchPrivacyManaged"
			AND (u."watchVisibility" = 'public' OR u."watchPrivacyEnabled")
			AND (u."watchSyncAttemptedAt" IS NULL
				OR u."watchSyncAttemptedAt" < ${dbDateFromNow(-SYNC_INTERVAL_MS)})
			AND NOT EXISTS (
				SELECT 1 FROM "WatchPrivacyMigration" m WHERE m."userDid" = u."did"
			)
			AND ${connected(Prisma.sql`u."did"`)}
		ORDER BY u."watchSyncAttemptedAt" ASC NULLS FIRST
		LIMIT 1
	`);
	return owner;
}

/** The Library, Notes or List scope of a connected account that waited longest. */
export async function nextContentSync(
	prisma: Pick<PrismaService, "$queryRaw">,
): Promise<{ id: string } | undefined> {
	const [scope] = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
		SELECT p."id" FROM "PrivacyScope" p
		JOIN "User" u ON u."did" = p."userDid"
		WHERE p."managed"
			AND p."targetVisibility" IS NULL
			AND p."status" IS DISTINCT FROM 'deleted'
			AND (p."visibility" = 'public' OR u."watchPrivacyEnabled")
			AND (p."syncAttemptedAt" IS NULL
				OR p."syncAttemptedAt" < ${dbDateFromNow(-SYNC_INTERVAL_MS)})
			AND ${connected(Prisma.sql`p."userDid"`)}
		ORDER BY p."syncAttemptedAt" ASC NULLS FIRST
		LIMIT 1
	`);
	return scope;
}
