import { Logger } from "@nestjs/common";
import {
	MemoryTmdbCacheStore,
	TMDB_CACHE_MAX_ENTRIES,
	type TmdbCacheStore,
} from "./tmdb-cache.store";
import { isBackground, RequestPacer, TmdbReadPriority } from "./tmdb-pacer";
import { httpDateMs, nowMs } from "../common/time";

/**
 * Shared HTTP plumbing for the TMDB v3 REST API.
 *
 * Responsibilities:
 *  - Fail fast with a descriptive error when TMDB_API_KEY is missing.
 *  - Apply a per-request timeout via AbortSignal.
 *  - Retry transient failures (network errors, 5xx) and 429 rate limits with
 *    bounded exponential backoff, honouring the Retry-After header when present.
 *  - Pace every attempt, retries included, below TMDB's rate limit, visitors
 *    before background work (ADR 0057).
 *  - Never retry other 4xx responses (e.g. 404 "not found"), so callers keep
 *    their existing not-found semantics.
 *  - Optionally cache idempotent GETs in a {@link TmdbCacheStore}: per-process
 *    memory by default, Redis when the app provides one (ADR 0041).
 *
 * Auth note: this client uses TMDB v3 query-param auth (?api_key=). The
 * codebase only configures TMDB_API_KEY (v3). If a v4 read access token is
 * ever introduced, prefer it via an `Authorization: Bearer <token>` header and
 * drop the query param — that change is isolated to this file.
 */

export const TMDB_BASE_URL = "https://api.themoviedb.org/3";
export const TMDB_TIMEOUT_MS = 10_000;
export const TMDB_MAX_RETRIES = 3;
/** Base backoff in ms; doubled each attempt (200, 400, 800...). */
export const TMDB_BACKOFF_BASE_MS = 200;
/**
 * TTL for reads that change slowly: movie, show, season, episode and person
 * details, credits, videos and watch providers. A day of staleness is the
 * accepted cost of a cache that survives deploys (ADR 0041).
 */
export const TMDB_DETAIL_CACHE_TTL_MS = 1000 * 60 * 60 * 24;
/** TTL for ranked or query-shaped lists: search, discover, trending, recommendations. */
export const TMDB_LIST_CACHE_TTL_MS = 1000 * 60 * 60;
/** TMDB rejects a request that appends more calls than this. */
export const TMDB_MAX_APPENDED_CALLS = 20;
/** Default TTL when a caller does not classify its read. */
export const TMDB_CACHE_TTL_MS = TMDB_LIST_CACHE_TTL_MS;
export { TMDB_CACHE_MAX_ENTRIES };

export class MissingTmdbApiKeyError extends Error {
	constructor() {
		super(
			"TMDB_API_KEY is not configured. Set TMDB_API_KEY in the backend environment to enable TMDB requests.",
		);
		this.name = "MissingTmdbApiKeyError";
	}
}

/**
 * The requested TMDB resource genuinely does not exist (HTTP 404 / not-found).
 * PERMANENT: the id is invalid and will never resolve, so callers on the
 * firehose path should drop the record rather than redeliver it.
 *
 * Carries the original caller-facing message (e.g. "Movie not found") so
 * existing `.rejects.toThrow("Movie not found")` expectations and
 * import-history's substring-based classifier keep working unchanged.
 */
export class TmdbNotFoundError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = "TmdbNotFoundError";
	}
}

/**
 * TMDB is unreachable or failing in a way that is not the record's fault: a
 * non-404 response after the retry budget is exhausted, a request timeout,
 * or a network error. TRANSIENT: the same request may succeed later, so callers
 * on the firehose path should NOT ack (so Tab redelivers) instead of dropping.
 */
export class TmdbServiceError extends Error {
	constructor(
		message: string,
		readonly status?: number,
		readonly cause?: unknown,
	) {
		super(message);
		this.name = "TmdbServiceError";
	}
}

/**
 * Translate a non-ok {@link TmdbResponse} into a typed error a caller can throw.
 *
 * Only HTTP 404 means the requested resource is missing. Authentication,
 * rate limits and other upstream failures are service errors, so HTTP callers
 * never mistake them for missing catalogue records and ingestion can retry.
 * `message` preserves the caller's existing diagnostic text.
 */
export function tmdbErrorForResponse(
	response: TmdbResponse,
	message: string,
): TmdbNotFoundError | TmdbServiceError {
	const status =
		typeof response.status === "number" ? response.status : undefined;
	if (status === 404) {
		return new TmdbNotFoundError(message, status);
	}
	return new TmdbServiceError(message, status);
}

/**
 * Minimal shape the callers depend on. Mirrors the parts of the Fetch
 * `Response` the existing services already branch on (`ok`, `status`, `json`),
 * so existing `if (!response.ok) { ... }` blocks keep working unchanged and
 * jest mocks that only provide `{ ok, json }` remain compatible.
 */
export interface TmdbResponse {
	ok: boolean;
	status: number;
	headers?: { get?(name: string): string | null };
	/** Never sent: the background lane had no room. A visitor may still ask. */
	refusedInBackground?: boolean;
	json<T>(): Promise<T>;
}

/** One read that can travel alone or appended to a request for its parent. */
export interface TmdbAppendableRead {
	/** Path relative to the parent, such as `season/1/images`. */
	path: string;
	/** URL that reads the same data on its own. */
	url: string;
	cacheKey: string;
}

/** Parsed JSON we may cache for a successful GET. */
type TMDBCachedResult = unknown;

/** A miss on its way to TMDB, and who it is for. */
interface InFlightRead {
	response: Promise<TmdbResponse>;
	priority: TmdbReadPriority;
}

/**
 * State shared by every client on one store: misses already on their way to
 * TMDB, and the pacer. Keyed by the store rather than held per client so the
 * app's services share one request per key and one rate limit; a client with
 * its own store keeps its own.
 */
interface SharedState {
	inFlight: Map<string, InFlightRead>;
	pacer: RequestPacer;
}
const sharedByStore = new WeakMap<TmdbCacheStore, SharedState>();

function sharedStateFor(store: TmdbCacheStore): SharedState {
	let shared = sharedByStore.get(store);
	if (!shared) {
		shared = { inFlight: new Map(), pacer: new RequestPacer() };
		sharedByStore.set(store, shared);
	}
	return shared;
}

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Decide how long to wait before a retry: exponential backoff, or the server's
 * Retry-After header (seconds, or an HTTP date) when that asks for longer. A
 * `Retry-After: 0` must not turn the retries into an immediate second burst.
 */
function computeBackoffMs(
	attempt: number,
	retryAfterHeader: string | null | undefined,
): number {
	const backoffMs = TMDB_BACKOFF_BASE_MS * 2 ** attempt;
	if (retryAfterHeader) {
		const asSeconds = Number(retryAfterHeader);
		if (Number.isFinite(asSeconds) && asSeconds >= 0) {
			return Math.max(backoffMs, Math.min(asSeconds * 1000, 30_000));
		}
		const asDate = httpDateMs(retryAfterHeader);
		if (!Number.isNaN(asDate)) {
			return Math.max(backoffMs, Math.min(asDate - nowMs(), 30_000));
		}
	}
	return backoffMs;
}

function getHeader(response: TmdbResponse, name: string): string | null {
	try {
		return response.headers?.get?.(name) ?? null;
	} catch {
		return null;
	}
}

/**
 * Per-service TMDB HTTP client. Holds the resolved api key and a response
 * cache store. Without an explicit store each instance gets its own in-memory
 * one, so each test that builds a fresh service also gets a fresh cache — no
 * cross-test bleed. In the running app every service shares the store from
 * `TmdbCacheModule`, so a show cached by one service is a hit for the others.
 */
export class TmdbHttpClient {
	private readonly logger: Logger;
	private readonly store: TmdbCacheStore;
	private readonly shared: SharedState;

	constructor(
		private readonly apiKey: string,
		loggerContext = "TmdbHttpClient",
		store?: TmdbCacheStore,
	) {
		this.logger = new Logger(loggerContext);
		this.store = store ?? new MemoryTmdbCacheStore();
		this.shared = sharedStateFor(this.store);
	}

	/** Clears the cache store. Exposed for tests / explicit invalidation. */
	clearCache(): Promise<void> {
		return this.store.clear();
	}

	private assertApiKey(): void {
		if (!this.apiKey) {
			throw new MissingTmdbApiKeyError();
		}
	}

	/**
	 * Perform a single fetch with a timeout. Returns a `TmdbResponse`-shaped
	 * object on an HTTP response, or throws on network error / timeout.
	 */
	private async fetchOnce(url: string): Promise<TmdbResponse> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), TMDB_TIMEOUT_MS);
		try {
			// Call the global fetch so jest mocks of global.fetch still apply.
			const response = (await fetch(url, {
				signal: controller.signal,
			})) as unknown as TmdbResponse;
			return response;
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Fetch a TMDB URL with retry/backoff. `url` must already include the
	 * api_key query param via {@link buildUrl}. Retries on network errors, 5xx
	 * and 429; does not retry other 4xx (so 404 not-found reaches the caller).
	 */
	async fetch(
		url: string,
		priority = new TmdbReadPriority(),
	): Promise<TmdbResponse> {
		this.assertApiKey();

		let lastError: unknown;
		for (let attempt = 0; attempt <= TMDB_MAX_RETRIES; attempt++) {
			const slot = await this.shared.pacer.acquire(priority);
			if (slot !== "granted") {
				this.logger.warn(
					`TMDB request to ${redactUrl(url)} not sent: the request queue is full.`,
				);
				return {
					ok: false,
					status: 429,
					refusedInBackground: slot === "refused in background",
					json: () => Promise.reject(new Error("TMDB request was not sent")),
				};
			}
			let response: TmdbResponse | undefined;
			try {
				response = await this.fetchOnce(url);
			} catch (error) {
				// Network error or timeout abort — retryable.
				lastError = error;
				if (attempt < TMDB_MAX_RETRIES) {
					this.logger.warn(
						`TMDB request to ${redactUrl(url)} failed (${error instanceof Error ? error.name : "unknown"}); retrying (attempt ${attempt + 1}/${TMDB_MAX_RETRIES}).`,
					);
					await sleep(computeBackoffMs(attempt, null));
					continue;
				}
				// Retries exhausted on a network/timeout failure: surface a typed
				// transient error so firehose callers can redeliver rather than drop.
				throw new TmdbServiceError(
					`TMDB request failed after ${TMDB_MAX_RETRIES} retries: ${error instanceof Error ? error.message : String(error)}`,
					undefined,
					error,
				);
			}

			// Only an explicit numeric status drives retry decisions. A response
			// without a status (e.g. a minimal test mock) is treated as terminal
			// so we never retry — and never consume extra queued mock responses.
			const status =
				typeof response.status === "number" ? response.status : undefined;

			// Retry on rate limit or transient server errors.
			if (status !== undefined && (status === 429 || status >= 500)) {
				if (attempt < TMDB_MAX_RETRIES) {
					const retryAfter =
						status === 429 ? getHeader(response, "retry-after") : null;
					this.logger.warn(
						`TMDB request to ${redactUrl(url)} returned ${status}; retrying (attempt ${attempt + 1}/${TMDB_MAX_RETRIES}).`,
					);
					const backoffMs = computeBackoffMs(attempt, retryAfter);
					// On 429 the pacer makes everyone wait, this retry included.
					if (status === 429) this.shared.pacer.pause(backoffMs);
					else await sleep(backoffMs);
					continue;
				}
			}

			// Success or non-retryable 4xx — hand back to caller as-is.
			return response;
		}

		// Exhausted retries on a transient failure with no usable response.
		throw new TmdbServiceError(
			"TMDB request failed after retries",
			undefined,
			lastError,
		);
	}

	/**
	 * Cached variant of {@link fetch} for idempotent GETs. Caches the parsed
	 * JSON of successful responses under `cacheKey` for `ttlMs`. On a cache hit
	 * returns a synthetic ok response wrapping the cached JSON. Non-ok responses
	 * are not cached unless the caller supplies a JSON value for a 404. That
	 * value is cached and returned as a successful response for the same TTL.
	 * Concurrent misses on one key share one request and its outcome, failures
	 * included: separate retries would multiply the load that caused them.
	 *
	 * `fresh` skips the cache read but still writes the result back. Use it
	 * where the result is persisted elsewhere, such as the Postgres catalogue:
	 * reading through the cache there would stack its TTL on top of the
	 * persisted copy's own refresh interval.
	 *
	 * Opt-in: only call this from safe detail/search GETs.
	 */
	async fetchCached(
		url: string,
		cacheKey: string,
		ttlMs: number = TMDB_CACHE_TTL_MS,
		options?: { notFoundValue?: Record<string, unknown>; fresh?: boolean },
	): Promise<TmdbResponse> {
		if (!options?.fresh) {
			const cached = await this.store.get(cacheKey);
			if (cached !== undefined) {
				return makeCachedResponse(cached);
			}
		}

		const { inFlight } = this.shared;
		const pending = inFlight.get(cacheKey);
		if (pending)
			return this.join(pending, () =>
				this.fetchCached(url, cacheKey, ttlMs, options),
			);

		const priority = new TmdbReadPriority();
		return this.register(
			cacheKey,
			priority,
			this.fetchAndStore(
				url,
				cacheKey,
				ttlMs,
				priority,
				options?.notFoundValue,
			),
		);
	}

	private register(
		cacheKey: string,
		priority: TmdbReadPriority,
		request: Promise<TmdbResponse>,
	): Promise<TmdbResponse> {
		const { inFlight } = this.shared;
		const response = request.finally(() => inFlight.delete(cacheKey));
		inFlight.set(cacheKey, { response, priority });
		return response;
	}

	/**
	 * Waits for a read someone else started. A visitor takes it out of the
	 * background lane, and reads again if that lane had just turned it away.
	 */
	private async join(
		pending: InFlightRead,
		readAgain: () => Promise<TmdbResponse>,
	): Promise<TmdbResponse> {
		if (isBackground()) return pending.response;
		this.shared.pacer.promote(pending.priority);
		const response = await pending.response;
		return response.refusedInBackground ? readAgain() : response;
	}

	/**
	 * Reads many small resources of one parent, up to
	 * {@link TMDB_MAX_APPENDED_CALLS} per request, through `append_to_response`.
	 * Each read is cached and coalesced under its own key, exactly as if
	 * {@link fetchCached} had read it alone, so both can serve each other.
	 *
	 * TMDB does not document what it returns for an appended path it cannot
	 * serve. A read whose block is absent or fails `isValid`, or whose whole
	 * request is refused as invalid, is therefore read alone. Rate limits and
	 * outages are not: that would multiply the load that caused them.
	 *
	 * Settles each read separately, in order: a failed request costs only the
	 * reads it carried.
	 */
	async fetchCachedAppended(
		parentUrl: string,
		reads: TmdbAppendableRead[],
		ttlMs: number,
		options: {
			isValid: (block: unknown) => boolean;
			notFoundValue?: Record<string, unknown>;
		},
	): Promise<PromiseSettledResult<TmdbResponse>[]> {
		const cached = await Promise.all(
			reads.map((read) => this.store.get(read.cacheKey)),
		);

		// No await until every miss is registered, so concurrent callers share.
		const { inFlight } = this.shared;
		const unclaimed = new Map<string, TmdbAppendableRead>();
		reads.forEach((read, index) => {
			if (cached[index] === undefined && !inFlight.has(read.cacheKey))
				unclaimed.set(read.cacheKey, read);
		});
		const misses = [...unclaimed.values()];
		for (let i = 0; i < misses.length; i += TMDB_MAX_APPENDED_CALLS) {
			const batch = misses.slice(i, i + TMDB_MAX_APPENDED_CALLS);
			// One priority per batch: a visitor who needs one read needs its request.
			const priority = new TmdbReadPriority();
			// A lone read gains nothing from also fetching its parent.
			const parent =
				batch.length > 1
					? this.fetchAppended(
							parentUrl,
							batch.map((read) => read.path),
							priority,
						)
					: undefined;
			for (const read of batch) {
				const request = (async () => {
					const appended = await parent;
					if (
						appended &&
						!appended.response.ok &&
						!isRefused(appended.response.status)
					)
						return appended.response;
					const block = appended?.blocks[read.path];
					if (!options.isValid(block))
						return this.fetchAndStore(
							read.url,
							read.cacheKey,
							ttlMs,
							priority,
							options.notFoundValue,
						);
					await this.store.set(read.cacheKey, block, ttlMs);
					return makeCachedResponse(block);
				})();
				void this.register(read.cacheKey, priority, request);
			}
		}

		return Promise.allSettled(
			reads.map((read, index) => {
				const value = cached[index];
				if (value !== undefined) return makeCachedResponse(value);
				const pending = inFlight.get(read.cacheKey) as InFlightRead;
				return this.join(pending, () =>
					this.fetchCached(read.url, read.cacheKey, ttlMs, options),
				);
			}),
		);
	}

	private async fetchAppended(
		parentUrl: string,
		paths: string[],
		priority: TmdbReadPriority,
	) {
		const response = await this.fetch(
			`${parentUrl}&append_to_response=${paths.join(",")}`,
			priority,
		);
		return {
			response,
			blocks: response.ok ? await response.json<Record<string, unknown>>() : {},
		};
	}

	private async fetchAndStore(
		url: string,
		cacheKey: string,
		ttlMs: number,
		priority: TmdbReadPriority,
		notFoundValue?: Record<string, unknown>,
	): Promise<TmdbResponse> {
		const response = await this.fetch(url, priority);
		const data = response.ok
			? await response.json<TMDBCachedResult>()
			: response.status === 404
				? notFoundValue
				: undefined;
		if (data === undefined) return response;
		await this.store.set(cacheKey, data, ttlMs);
		return makeCachedResponse(data);
	}
}

/** Statuses that reject the request itself rather than report trouble at TMDB. */
function isRefused(status: number): boolean {
	return status === 400 || status === 404 || status === 422;
}

/** Wrap an already-parsed JSON value in a Response-like object. */
function makeCachedResponse(value: TMDBCachedResult): TmdbResponse {
	return {
		ok: true,
		status: 200,
		json: <T>() => Promise.resolve(value as T),
	};
}

/** Strip the api_key from a URL for safe logging. */
function redactUrl(url: string): string {
	return url.replace(/api_key=[^&]+/, "api_key=***");
}
