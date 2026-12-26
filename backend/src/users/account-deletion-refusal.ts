import type { AccountDeletionJobData } from "./background-job-data";

const NAMED_IN_MESSAGE = 5;
const UNAVAILABLE = new Set([502, 503, 504]);
/** Errors about the session, which some PDSs send with status 400. */
const SESSION_ERRORS = new Set([
	"AuthenticationRequired",
	"AuthMissing",
	"ExpiredToken",
	"InvalidToken",
]);

/**
 * The HTTP status with which a PDS refused one record, or undefined when the
 * failure says nothing about that record: no answer, an unavailable PDS, a rate
 * limit, or a session that no longer works. A 500 does count: a PDS that fails on
 * one broken record answers it every time.
 */
export function pdsRefusalStatus(error: unknown): number | undefined {
	const seen = new Set<unknown>();
	while (error && typeof error === "object" && !seen.has(error)) {
		seen.add(error);
		const {
			status,
			error: code,
			// WatchMigrationPdsError, for private records.
			code: privateCode,
			cause,
		} = error as Record<string, unknown>;
		if (typeof status === "number")
			// XRPC reports a request without a usable answer as status 1 or 2.
			return status >= 400 &&
				status !== 401 &&
				status !== 429 &&
				!UNAVAILABLE.has(status) &&
				!SESSION_ERRORS.has(String(code ?? privateCode))
				? status
				: undefined;
		error = cause;
	}
	return undefined;
}

/** What to tell the User about records that were not deleted, if there are any.
 * Private records are counted but not named: the message is also logged. */
export function accountDeletionRefusalMessage({
	refused = [],
	stoppedSteps = [],
}: AccountDeletionJobData): string | undefined {
	if (!refused.length) return undefined;
	// `<space type>/<space key>` stands for everything in that Space. It is not a
	// record itself, so count it only when none of its records was tried.
	const records = refused.filter(
		(key) =>
			!isWholeSpace(key) ||
			!refused.some((other) => other.startsWith(`${key}/`)),
	);
	// Public keys are `<collection>/<rkey>`; private ones start with a Space.
	const isPrivate = (key: string) => PRIVATE_KEY.test(key);
	const named = records.filter((key) => !isPrivate(key));
	const hidden = records.length - named.length;
	const shown = named.slice(0, NAMED_IN_MESSAGE);
	const parts = [
		...shown,
		...(named.length > shown.length
			? [`${named.length - shown.length} more`]
			: []),
		...(hidden ? [`${hidden} private`] : []),
	];
	const open = stoppedSteps.length || refused.some(isWholeSpace);
	const count = `${open ? "at least " : ""}${records.length} ${records.length === 1 ? "record" : "records"}`;
	return [
		`Your data store refused to delete ${count}, so your Opnshelf account was kept.`,
		`Not deleted: ${parts.join(", ")}.`,
		...(named.some((key) => MIRROR_KEY.test(key))
			? [
					"Reviews whose Blog Mirror is still online were kept too. If you turned off blog publishing, connect it again first.",
				]
			: []),
		...(hidden
			? ["If you removed Private data access, connect it again first."]
			: []),
		"You can try again from Settings.",
	].join(" ");
}

const isWholeSpace = (key: string) =>
	PRIVATE_KEY.test(key) &&
	key.split("/").length === 2 &&
	// Deleted as one record, whatever the retired Space held.
	!key.startsWith("xyz.opnshelf.settings/");

const MIRROR_KEY = /^(site\.standard|app\.offprint)\.document/;
const PRIVATE_KEY = /^xyz\.opnshelf\.(watches|library|notes|lists|settings)\//;
