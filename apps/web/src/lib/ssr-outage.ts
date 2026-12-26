import { client, getHttpStatus } from "@opnshelf/api";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Longest one API call, its retry included, may hold up a server render. A
 * healthy answer can take the API's whole TMDB queue (`TMDB_MAX_QUEUE_MS`, 5 s)
 * plus one slow attempt (`TMDB_TIMEOUT_MS`, 10 s). It does not cover the API's
 * retries after a slow attempt; by then the visitor is better off with an error
 * page.
 */
export const SSR_API_DEADLINE_MS = 15_000;

/** Long enough to outlive a short failure, too short for a visitor to notice. */
export const SSR_RETRY_DELAY_MS = 250;

/** The API, or the proxy in front of it, was briefly unable to answer. */
const BRIEFLY_UNAVAILABLE = new Set([502, 503, 504]);

/**
 * Give every API call made through the shared client a time limit, and one quick
 * retry when it got no response or a 502, 503 or 504. The browser does not load
 * a page again when its server render failed, so without the retry one short
 * failure leaves the visitor on the error page.
 *
 * This wraps `fetch` instead of using React Query's `retry`, because both
 * attempts have to share one time limit.
 */
export function installApiDeadline() {
	client.interceptors.request.use((request, options) => {
		const send = options.fetch ?? globalThis.fetch;
		options.fetch = () => fetchWithDeadline(send, request);
		return request;
	});
}

async function fetchWithDeadline(
	send: typeof globalThis.fetch,
	request: Request,
): Promise<Response> {
	const deadline = new AbortController();
	const signal = AbortSignal.any([request.signal, deadline.signal]);
	const attempt = async () => {
		const response = await send(new Request(request, { signal }));
		// Read the body here, so an API that stalls halfway through its answer
		// runs into the same deadline.
		const body = response.body && (await response.arrayBuffer());
		return body ? new Response(body, response) : response;
	};
	const timer = setTimeout(
		() =>
			deadline.abort(
				new DOMException(
					"This page took too long to load. Please try again.",
					"TimeoutError",
				),
			),
		SSR_API_DEADLINE_MS,
	);
	try {
		const [first] = await Promise.allSettled([attempt()]);
		const failedBriefly =
			first.status === "rejected" ||
			BRIEFLY_UNAVAILABLE.has(first.value.status);
		if (failedBriefly && request.method === "GET" && !signal.aborted) {
			await new Promise((resolve) => setTimeout(resolve, SSR_RETRY_DELAY_MS));
			if (!signal.aborted) return await attempt();
		}
		if (first.status === "rejected") throw first.reason;
		return first.value;
	} finally {
		// Until it fires, the timer keeps the call and everything the render hangs
		// off it in memory.
		clearTimeout(timer);
	}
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
