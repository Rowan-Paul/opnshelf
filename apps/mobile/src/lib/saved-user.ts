import type { UserDto } from "@opnshelf/api";
import * as SecureStore from "expo-secure-store";

/**
 * The signed-in user as last confirmed by the API, so a launch can start on the
 * tabs while `/auth/me` confirms it again. It only says whose app to draw:
 * every request still authenticates with the session token.
 *
 * Holds what the profile already shows publicly, and only for an account that
 * finished onboarding and email verification. The entry names its session, so
 * one that outlives a sign-out or an account switch is ignored.
 */
export const SAVED_USER_KEY = "opnshelf_signed_in_user";
/** The head start is optional, so a launch waits no longer than this for it. */
const READ_TIMEOUT_MS = 1_000;

type SavedUser = Pick<UserDto, "did" | "handle" | "displayName" | "avatar">;

/** Enough of the random session id to tell sessions apart, never the token. */
function sessionMark(token: string): string {
	return token.slice(-8);
}

function isText(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

function parse(raw: string): (SavedUser & { session: string }) | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!value || typeof value !== "object") return null;
	const { session, did, handle, displayName, avatar } = value as Record<
		string,
		unknown
	>;
	if (!isText(session) || !isText(did) || !isText(handle)) return null;
	if (displayName !== null && typeof displayName !== "string") return null;
	if (avatar !== null && typeof avatar !== "string") return null;
	return { session, did, handle, displayName, avatar };
}

let stored: string | null = null;
// Changes are applied in order, so a wipe right after a save always wins.
let writing: Promise<void> = Promise.resolve();

function change(next: string | null): Promise<void> {
	writing = writing.then(async () => {
		// Every launch confirms the same user; skip the write when nothing moved.
		if (next !== null && next === stored) return;
		try {
			if (next === null) await SecureStore.deleteItemAsync(SAVED_USER_KEY);
			else await SecureStore.setItemAsync(SAVED_USER_KEY, next);
			stored = next;
		} catch {
			// A failed save costs the head start; a failed wipe leaves an entry
			// that no other session will read.
			console.error("Failed to update the saved user");
		}
	});
	return writing;
}

/**
 * The user saved for this session, or `null` when the entry is missing,
 * malformed, unreadable, slow to read or from another session.
 */
export async function loadSavedUser(token: string): Promise<UserDto | null> {
	let raw: string | null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		raw = await Promise.race([
			SecureStore.getItemAsync(SAVED_USER_KEY),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS);
			}),
		]);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
	const saved = raw ? parse(raw) : null;
	if (saved?.session !== sessionMark(token)) return null;
	stored = raw;
	const { did, handle, displayName, avatar } = saved;
	return {
		did,
		handle,
		displayName,
		avatar,
		// Only settled accounts are saved. The profile links stay empty, which
		// keeps their switches disabled until the API has answered.
		needsOnboarding: false,
		onboardingCompletedAt: null,
		needsEmailVerification: false,
		emailVerifiedAt: null,
		blueskyProfileUrl: null,
		tangledProfileUrl: null,
		showBlueskyOnProfile: false,
		showTangledOnProfile: false,
		showAtmochiOnProfile: false,
	};
}

/** Saves a user the API just confirmed for this session. */
export function saveConfirmedUser(token: string, user: UserDto): Promise<void> {
	if (user.needsOnboarding || user.needsEmailVerification)
		return forgetSavedUser();
	const { did, handle, displayName, avatar } = user;
	return change(
		JSON.stringify({
			session: sessionMark(token),
			did,
			handle,
			displayName,
			avatar,
		}),
	);
}

/** Wipes the saved user. Never rejects: the session mark already guards it. */
export function forgetSavedUser(): Promise<void> {
	return change(null);
}
