import { userSegment } from "@opnshelf/api";
import { redirect } from "@tanstack/react-router";

/**
 * Shared links name the User by DID so they outlive a handle change (ADR 0067).
 * Once the User is known, send the reader to the same page under the current
 * handle. Works for `/profile/{user}/…` and `/reviews/{user}/…`.
 */
export function redirectDidLink(
	segment: string,
	handle: string,
	location: { pathname: string; searchStr: string; hash: string },
): void {
	if (!segment.startsWith("did:")) return;
	const parts = location.pathname.split("/");
	parts[2] = userSegment(handle);
	throw redirect({
		href: `${parts.join("/")}${location.searchStr}${location.hash ? `#${location.hash}` : ""}`,
		replace: true,
	});
}
