const PENDING = "opnshelf-bluesky-check-in";

/** A check-in waiting for the User to come back from connecting Bluesky. */
export interface PendingBlueskyCheckIn {
	did: string;
	rkey: string;
	returnTo: string;
	/** Set only by the successful return from this tab's authorization. */
	granted?: true;
}

// Browsers can block storage. The User then connects without the check-in
// being posted, and is asked again next time.

/** Connecting leaves the page, so the check-in is remembered for this tab. */
export function rememberBlueskyCheckIn(pending: PendingBlueskyCheckIn) {
	try {
		sessionStorage.setItem(PENDING, JSON.stringify(pending));
	} catch {}
}

/** Mark the waiting check-in as approved; returns the page the User left. */
export function grantBlueskyCheckIn(): string | undefined {
	const pending = readBlueskyCheckIn();
	if (!pending) return undefined;
	rememberBlueskyCheckIn({ ...pending, granted: true });
	return pending.returnTo;
}

export function readBlueskyCheckIn(): PendingBlueskyCheckIn | null {
	try {
		return JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
	} catch {
		return null;
	}
}

export function forgetBlueskyCheckIn() {
	try {
		sessionStorage.removeItem(PENDING);
	} catch {}
}
