import { File, Paths } from "expo-file-system";

/**
 * Remembers which session ended while its token may still be in SecureStore, so
 * a delete that failed or never finished cannot sign the User in again after a
 * restart. A plain file, because it is needed exactly when SecureStore is not
 * working. It holds the end of the random session id, never the token.
 */
const FILE_NAME = "ended-session";

function mark(token: string): string {
	return token.slice(-8);
}

/** Best effort, like the two below: without it `/auth/me` still decides. */
export function markSessionEnded(token: string): void {
	try {
		new File(Paths.document, FILE_NAME).writeSync(mark(token));
	} catch {
		console.error("Failed to note the ended session");
	}
}

export function isSessionEnded(token: string): boolean {
	try {
		const file = new File(Paths.document, FILE_NAME);
		return file.exists && file.textSync() === mark(token);
	} catch {
		return false;
	}
}

/** Call once SecureStore no longer holds the ended session's token. */
export function clearEndedSession(): void {
	try {
		const file = new File(Paths.document, FILE_NAME);
		if (file.exists) file.delete();
	} catch {
		// It matches one ended session only, so a leftover file is harmless.
	}
}
