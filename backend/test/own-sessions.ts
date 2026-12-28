import { Prisma } from "../src/generated/client";

/** Background sync takes the longest-waiting connected account of the whole
 * database, which suites share. Shows it only the sessions of these accounts. */
export function ownSessions(query: Prisma.Sql, dids: string[]) {
	const own = dids.map((did) => `'${did}'`).join() || "NULL";
	return new Prisma.Sql(
		query.strings.map((text) =>
			text.replaceAll(
				'"AuthSession"',
				`(SELECT * FROM "AuthSession" WHERE "userDid" IN (${own})) sessions`,
			),
		),
		query.values,
	);
}
