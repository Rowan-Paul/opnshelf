/**
 * The unique User filter for a public path segment: a handle, or the DID that
 * shared links carry so they outlive a handle change (ADR 0067).
 */
export function userByHandleOrDid(
	identifier: string,
): { did: string } | { handle: string } {
	const value = identifier.trim().replace(/^@/, "");
	return value.startsWith("did:")
		? { did: value }
		: { handle: value.toLowerCase() };
}
