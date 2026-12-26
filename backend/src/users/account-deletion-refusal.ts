import type { AccountDeletionJobData } from "./background-job-data";

const NAMED_IN_MESSAGE = 5;
/** Errors about the session, which some PDSs send with status 400. */
const SESSION_ERRORS = new Set([
	"AuthenticationRequired",
	"AuthMissing",
	"ExpiredToken",
	"InvalidToken",
]);

/**
 * The HTTP status with which a PDS refused one record, or undefined when the
 * failure says nothing about that record: no answer, a rate limit, or a session
 * that no longer works.
 */
export function pdsRefusalStatus(error: unknown): number | undefined {
	const seen = new Set<unknown>();
	while (error && typeof error === "object" && !seen.has(error)) {
		seen.add(error);
		const { status, error: code, cause } = error as Record<string, unknown>;
		if (typeof status === "number")
			// XRPC reports a request without a usable answer as status 1 or 2.
			return status >= 400 &&
				status !== 401 &&
				status !== 429 &&
				!SESSION_ERRORS.has(String(code))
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
	// Public keys are `<collection>/<rkey>`; private ones start with a Space.
	const isPrivate = (key: string) => PRIVATE_KEY.test(key);
	const named = refused.filter((key) => !isPrivate(key));
	const hidden = refused.length - named.length;
	const shown = named.slice(0, NAMED_IN_MESSAGE);
	const parts = [
		...shown,
		...(named.length > shown.length
			? [`${named.length - shown.length} more`]
			: []),
		...(hidden ? [`${hidden} private`] : []),
	];
	// `<space type>/<space key>` stands for everything in that Space.
	const open = stoppedSteps.length || refused.some(isWholeSpace);
	const count = `${open ? "at least " : ""}${refused.length} ${refused.length === 1 ? "record" : "records"}`;
	return [
		`Your data store refused to delete ${count}, so your Opnshelf account was kept.`,
		`Not deleted: ${parts.join(", ")}.`,
		...(named.some((key) => key.startsWith("site.standard.document/"))
			? [
					"Reviews with a blog copy that is still online were kept too. If you turned off blog publishing, connect it again first.",
				]
			: []),
		...(hidden
			? ["If you removed Private data access, connect it again first."]
			: []),
		"You can try again from Settings.",
	].join(" ");
}

const isWholeSpace = (key: string) =>
	PRIVATE_KEY.test(key) && key.split("/").length === 2;

const PRIVATE_KEY = /^xyz\.opnshelf\.(watches|library|notes|lists|settings)\//;
