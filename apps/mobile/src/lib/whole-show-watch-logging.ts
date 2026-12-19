const failureIds = new WeakMap<object, string>();

/** Correlate a whole-show Watch with the API even if fetch never returns a response. */
export const fetchWholeShowWatch: typeof fetch = async (input, init) => {
	// The generated client passes a Request. Leave any other call unchanged.
	if (!(input instanceof Request) || init !== undefined) {
		return globalThis.fetch(input, init);
	}

	let id: string;
	try {
		const { uuid } = await import("expo");
		id = uuid.v4();
		input.headers.set("X-Opnshelf-Client-Request-ID", id);
	} catch {
		// Logging must not block a Watch if the platform cannot supply an ID.
		return globalThis.fetch(input);
	}

	try {
		return await globalThis.fetch(input);
	} catch (error) {
		if (typeof error === "object" && error !== null) {
			failureIds.set(error, id);
		}
		throw error;
	}
};

export function wholeShowWatchFailureId(error: unknown): string | undefined {
	return typeof error === "object" && error !== null
		? failureIds.get(error)
		: undefined;
}
