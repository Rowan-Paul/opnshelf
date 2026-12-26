import { client, getHttpStatus } from "@opnshelf/api";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Longest one API call may hold up a server render. A healthy answer can take
 * the API's whole TMDB queue (`TMDB_MAX_QUEUE_MS`, 5 s) plus one slow attempt
 * (`TMDB_TIMEOUT_MS`, 10 s). It does not cover the API's retries after a slow
 * attempt; by then the visitor is better off with an error page.
 */
export const SSR_API_DEADLINE_MS = 15_000;

/** Long enough to outlive a dropped connection, too short for a visitor to notice. */
export const SSR_RETRY_DELAY_MS = 250;

/**
 * Retry policy for queries during a server render. React Query's own server
 * default is no retries, because the visitor sees nothing until they are done.
 * Retry once when no response arrived at all; an HTTP error is an answer, and
 * a call that already used up the deadline must not get a second one.
 */
export function retryUnansweredOnce(
	failureCount: number,
	error: unknown,
): boolean {
	if (failureCount > 0 || typeof error !== "object" || error === null)
		return false;
	const { apiRequestCreated, apiResponseReceived, name } = error as Record<
		string,
		unknown
	>;
	return (
		apiRequestCreated === true &&
		apiResponseReceived === false &&
		name !== "TimeoutError" &&
		name !== "AbortError"
	);
}

/** Give every API call made through the shared client a time limit. */
export function installApiDeadline() {
	const timers = new WeakMap<Request, ReturnType<typeof setTimeout>>();
	// Clear the timer as soon as a call ends: until it fires, it keeps the call
	// and everything the render hangs off it in memory.
	const clear = (request: Request | undefined) => {
		if (request) clearTimeout(timers.get(request));
	};

	client.interceptors.request.use((request) => {
		const deadline = new AbortController();
		const limited = new Request(request, {
			signal: AbortSignal.any([request.signal, deadline.signal]),
		});
		timers.set(
			limited,
			setTimeout(
				() =>
					deadline.abort(
						new DOMException(
							"This page took too long to load. Please try again.",
							"TimeoutError",
						),
					),
				SSR_API_DEADLINE_MS,
			),
		);
		return limited;
	});
	client.interceptors.response.use(async (response, request) => {
		// Read the body here, so an API that stalls halfway through its answer
		// runs into the same deadline.
		const body = response.body && (await response.arrayBuffer());
		clear(request);
		return body ? new Response(body, response) : response;
	});
	client.interceptors.error.use((error, _response, request) => {
		clear(request);
		return error;
	});
}

const incompleteRenders = new WeakSet<Request>();

/**
 * Record that a loader is about to render a page without its main content.
 * Only a temporary failure counts: a 404 or 403 is the API's real answer.
 */
export const reportIncompleteRender = createIsomorphicFn()
	.server((error: unknown): void => {
		const status = getHttpStatus(error);
		if (status === undefined || status === 429 || status >= 500)
			incompleteRenders.add(getRequest());
	})
	.client((_error: unknown): void => {});

/**
 * Answer 503 for a page that lost its main content to an outage. The browser
 * still shows it and fetches the rest itself, but a crawler comes back later
 * instead of indexing the empty page.
 */
export function applyOutageStatus(
	request: Request,
	response: Response,
): Response {
	if (response.status !== 200 || !incompleteRenders.has(request))
		return response;
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	headers.set("Retry-After", "60");
	return new Response(response.body, { headers, status: 503 });
}
