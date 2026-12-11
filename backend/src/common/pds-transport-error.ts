/** Recognize fixed transport codes even when XRPC wraps the cause. */
export function isSocketFailure(error: unknown): boolean {
	const seen = new Set<object>();
	while (error && typeof error === "object" && !seen.has(error)) {
		seen.add(error);
		const candidate = error as { code?: unknown; cause?: unknown };
		if (
			candidate.code === "UND_ERR_SOCKET" ||
			candidate.code === "ECONNRESET" ||
			(error instanceof Error && error.message === "UND_ERR_SOCKET error")
		)
			return true;
		error = candidate.cause;
	}
	return false;
}
