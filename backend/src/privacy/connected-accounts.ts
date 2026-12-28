import { dbNow } from "../common/time";
import type { PrismaService } from "../prisma/prisma.service";

/** The accounts background sync can act for: those with a live OAuth session.
 * The others wait for reconnection (ADR 0047). Trying them anyway can only fail. */
export async function connectedAccounts(
	prisma: Pick<PrismaService, "authSession">,
	dids: string[],
): Promise<Set<string>> {
	if (!dids.length) return new Set();
	const sessions = await prisma.authSession.findMany({
		where: {
			userDid: { in: dids },
			kind: "oauth",
			expiresAt: { gt: dbNow() },
		},
		select: { userDid: true },
		distinct: ["userDid"],
	});
	return new Set(sessions.map((session) => session.userDid));
}
