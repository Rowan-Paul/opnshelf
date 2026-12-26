import {
	configureApiClient,
	getSessionToken,
	setDeviceIdentity,
	setSessionToken,
} from "@opnshelf/api";
import * as SecureStore from "expo-secure-store";
import { nativeDeviceIdentity } from "./device";
import { env } from "./env";
import { forgetSavedUser } from "./saved-user";
import { clearSignedOut, isSignedOut, markSignedOut } from "./signed-out";

const SESSION_TOKEN_KEY = "opnshelf_session_token";

/**
 * Point the shared `@opnshelf/api` client at the backend. The base URL comes
 * from env (see `lib/env.ts`); it is never hardcoded with a secret.
 */
export function initializeApiClient(): void {
	configureApiClient(env.apiUrl);
	// Claim this install as a Device (ADR-0015). Fire-and-forget: the id only
	// needs to be attached before the app's first authenticated request, and a
	// failure here must not block startup.
	void nativeDeviceIdentity()
		.then(setDeviceIdentity)
		.catch(() => setDeviceIdentity(null));
}

/** How long a storage write may hold up its caller and the next write. */
const WRITE_TIMEOUT_MS = 5_000;
const DELETE_RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

/** Counts changes of the token in use, so a slow read never undoes a newer one. */
let tokenChanges = 0;
/** Counts saves and sign-outs as they start, so a replaced save is noticed. */
let requests = 0;
let lastWrite: Promise<unknown> = Promise.resolve();
let saving: { token: string; done: Promise<void> } | null = null;

/** A sign-in that a later sign-in or sign-out replaced before it was stored. */
export class SessionSupersededError extends Error {
	constructor() {
		super("A newer sign-in or sign-out replaced this one");
		this.name = "SessionSupersededError";
	}
}

/**
 * Runs storage writes one after another. Rejects when one fails or takes too
 * long, and then lets the next one start. A write that lands after it was
 * replaced is undone by writing the token in use again.
 */
function writeInOrder(
	token: () => string | null,
	isCurrent: () => boolean,
	onStored?: () => void,
): Promise<void> {
	const write = lastWrite.then(() => {
		const done = (async () => {
			if (!isCurrent()) return;
			const value = token();
			if (value) await SecureStore.setItemAsync(SESSION_TOKEN_KEY, value);
			else await SecureStore.deleteItemAsync(SESSION_TOKEN_KEY);
			if (!isCurrent()) void syncStorage();
			else onStored?.();
		})();
		return new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error("Session storage did not answer")),
				WRITE_TIMEOUT_MS,
			);
			void done.then(resolve, reject).finally(() => clearTimeout(timer));
		});
	});
	lastWrite = write.catch(() => undefined);
	return write;
}

/** Makes storage hold the token in use. A delete that fails is tried again. */
async function syncStorage(attempt = 0): Promise<void> {
	const request = requests;
	const isCurrent = () => request === requests;
	try {
		await writeInOrder(getSessionToken, isCurrent);
	} catch {
		console.error("Failed to update the stored session");
		const delay = DELETE_RETRY_DELAYS_MS[attempt];
		if (delay === undefined) return;
		setTimeout(() => {
			if (isCurrent() && !getSessionToken()) void syncStorage(attempt + 1);
		}, delay);
	}
}

/**
 * Load a persisted session token (native apps can't use cookies) and apply it
 * to the API client. Returns the token if present. Once the token has changed in
 * this run, the one in use is returned: storage may still be behind.
 */
export async function loadSessionToken(): Promise<string | null> {
	try {
		const token = await SecureStore.getItemAsync(SESSION_TOKEN_KEY);
		if (tokenChanges > 0) return getSessionToken();
		if (token && isSignedOut()) {
			endSession();
			return null;
		}
		setSessionToken(token);
		return token;
	} catch (error) {
		if (tokenChanges > 0) return getSessionToken();
		setSessionToken(null);
		throw error;
	}
}

/**
 * Store the token of a new sign-in, then use it. Rejects without changing
 * anything when it cannot be stored in time, or when a sign-out or another save
 * started after this one. Of two overlapping sign-ins the one that got its token
 * last wins, whichever the User started first. The user saved for the previous
 * session goes with that session.
 */
export function saveSessionToken(token: string): Promise<void> {
	// Android can complete one sign-in along two paths at once.
	if (saving?.token === token) return saving.done;
	const request = ++requests;
	let givenUp = false;
	const isCurrent = () => !givenUp && request === requests;
	const save = async () => {
		try {
			await writeInOrder(
				() => token,
				isCurrent,
				() => {
					setSessionToken(token);
					tokenChanges += 1;
					clearSignedOut();
					// Not awaited: the new token is in use, so callers must drop the
					// previous session's queries now. The wipe is queued ahead of any
					// later save.
					void forgetSavedUser();
				},
			);
		} catch (error) {
			if (!isCurrent()) throw new SessionSupersededError();
			// The caller hears that it failed, so a late write must not count.
			givenUp = true;
			throw error;
		}
		if (!isCurrent()) throw new SessionSupersededError();
	};
	const current = {
		token,
		done: save().finally(() => {
			if (saving === current) saving = null;
		}),
	};
	saving = current;
	return current.done;
}

/** A sign-out that starts now wins from a sign-in that is still being stored. */
export function cancelPendingSignIn(): void {
	requests += 1;
	saving = null;
}

/**
 * Stop using the session at once, whatever storage does; its token is deleted in
 * the background. A sign-in that is still being stored goes on.
 */
export function endSession(): void {
	setSessionToken(null);
	tokenChanges += 1;
	// Before the delete, and kept until the next sign-in has completed.
	markSignedOut();
	void forgetSavedUser();
	void syncStorage();
}
