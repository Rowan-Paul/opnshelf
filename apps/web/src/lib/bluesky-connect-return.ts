const PENDING = "opnshelf-bluesky-check-in";

/** A check-in waiting for the User to come back from connecting Bluesky. */
export interface PendingBlueskyCheckIn {
	did: string;
	rkey: string;
	returnTo: string;
}

/** Connecting leaves the page, so the check-in is remembered for this tab. */
export function rememberBlueskyCheckIn(pending: PendingBlueskyCheckIn) {
	sessionStorage.setItem(PENDING, JSON.stringify(pending));
}

export function readBlueskyCheckIn(): PendingBlueskyCheckIn | null {
	try {
		return JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
	} catch {
		return null;
	}
}

export function forgetBlueskyCheckIn() {
	sessionStorage.removeItem(PENDING);
}
