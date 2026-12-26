import {
	configureApiClient,
	getSessionToken,
	setDeviceIdentity,
	setSessionToken,
} from "@opnshelf/api";
import * as SecureStore from "expo-secure-store";
import { nativeDeviceIdentity } from "./device";
import {
	clearEndedSession,
	isSessionEnded,
	markSessionEnded,
} from "./ended-session";
import { env } from "./env";
import { forgetSavedUser } from "./saved-user";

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

/** How long one storage write may hold up the next. */
const WRITE_TIMEOUT_MS = 2_000;
const DELETE_RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

/** Counts changes of the token in use, so a slow read never undoes a newer one. */
let tokenChanges = 0;
/** Counts sign-ins and sign-outs as they start, so only the last one counts. */
let requests = 0;
let writesStarted = 0;
let lastWrite: Promise<unknown> = Promise.resolve();
let saving: { token: string; done: Promise<void> } | null = null;

/** A sign-in that a later sign-in or sign-out replaced before it was stored. */
export class SessionSupersededError extends Error {
	constructor() {
		super("A newer sign-in or sign-out replaced this one");
		this.name = "SessionSupersededError";
	}
}

/** `late`: something newer was asked for or started before this write landed. */
type WriteResult = "skipped" | "landed" | "late";

/**
 * Runs storage writes one after another. One that hangs stops holding up the
 * next after a while: `settled` then rejects, while `done` keeps waiting. After
 * a `late` write the caller has to bring storage back in line.
 */
function writeInOrder(token: () => string | null, isCurrent: () => boolean) {
	const done = lastWrite.then(async (): Promise<WriteResult> => {
		if (!isCurrent()) return "skipped";
		const order = ++writesStarted;
		const value = token();
		if (value) await SecureStore.setItemAsync(SESSION_TOKEN_KEY, value);
		else await SecureStore.deleteItemAsync(SESSION_TOKEN_KEY);
		if (!isCurrent() || order !== writesStarted) return "late";
		clearEndedSession();
		return "landed";
	});
	const settled = lastWrite.then(
		() =>
			new Promise<void>((resolve, reject) => {
				const timer = setTimeout(
					() => reject(new Error("Session storage did not answer")),
					WRITE_TIMEOUT_MS,
				);
				void done
					.then(() => resolve(), reject)
					.finally(() => clearTimeout(timer));
			}),
	);
	lastWrite = settled.catch(() => undefined);
	return { done, settled };
}

/** Makes storage hold the token in use. A delete that fails is tried again. */
async function syncStorage(attempt = 0): Promise<void> {
	const request = requests;
	const isCurrent = () => request === requests;
	const { done, settled } = writeInOrder(getSessionToken, isCurrent);
	void done.then(
		(result) => {
			if (result === "late") void syncStorage();
		},
		() => undefined,
	);
	try {
		await settled;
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
		if (token && isSessionEnded(token)) {
			endSession(null);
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
 * anything when it cannot be stored or when a later sign-in or sign-out replaced
 * it. The user saved for the previous session goes with that session.
 */
export function saveSessionToken(token: string): Promise<void> {
	// Android can complete one sign-in along two paths at once.
	if (saving?.token === token) return saving.done;
	const request = ++requests;
	const isCurrent = () => request === requests;
	const save = async () => {
		const result = await writeInOrder(() => token, isCurrent).done;
		if (!isCurrent()) {
			if (result !== "skipped") {
				markSessionEnded(token);
				void syncStorage();
			}
			throw new SessionSupersededError();
		}
		setSessionToken(token);
		tokenChanges += 1;
		if (result === "late") void syncStorage();
		// Not awaited: the new token is in use, so callers must drop the previous
		// session's queries now. The wipe is queued ahead of any later save.
		void forgetSavedUser();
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
 * Stop using this session at once, whatever storage does; its token is deleted
 * in the background. Returns false, and changes nothing, when another session
 * has replaced it. A sign-in that is still being stored goes on.
 */
export function endSession(token: string | null): boolean {
	if (getSessionToken() !== token) return false;
	if (token) markSessionEnded(token);
	setSessionToken(null);
	tokenChanges += 1;
	void forgetSavedUser();
	void syncStorage();
	return true;
}
