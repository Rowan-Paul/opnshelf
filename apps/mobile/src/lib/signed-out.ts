import { File, Paths } from "expo-file-system";

/**
 * Remembers that the User is signed out while a token may still be in
 * SecureStore: a delete can fail, or a cancelled sign-in can be written after
 * all. A launch ignores any stored token until a new sign-in has completed. A
 * plain file, because it is needed exactly when SecureStore is not working.
 */
const FILE_NAME = "signed-out";

/** Best effort: without the file, `/auth/me` still judges a leftover token. */
export function markSignedOut(): void {
	try {
		new File(Paths.document, FILE_NAME).writeSync("");
	} catch {
		console.error("Failed to note the sign-out");
	}
}

export function isSignedOut(): boolean {
	try {
		return new File(Paths.document, FILE_NAME).exists;
	} catch {
		return false;
	}
}

/** Call only once the token of the new sign-in is stored and in use. */
export function clearSignedOut(): void {
	try {
		const file = new File(Paths.document, FILE_NAME);
		if (file.exists) file.delete();
	} catch {
		// The next launch then asks for one more sign-in.
		console.error("Failed to clear the noted sign-out");
	}
}
