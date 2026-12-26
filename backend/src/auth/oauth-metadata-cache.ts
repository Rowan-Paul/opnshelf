import type {
	AuthorizationServerMetadataCache,
	OAuthAuthorizationServerMetadata,
} from "@atproto/oauth-client-node";
import { nowMs } from "../common/time";

const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";
const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";

/** How old metadata may be before a restored session asks for it again. */
const SESSION_MAX_AGE_MS = 60 * 60 * 1000;
/** Login keeps the 60 seconds that the OAuth client uses by default. */
const LOGIN_MAX_AGE_MS = 60 * 1000;
/** Counted from the last real answer, so an outage cannot extend it. */
const MAX_STALE_MS = 24 * 60 * 60 * 1000;
/** After a failure with old metadata at hand, use that for a while. */
const STALE_RETRY_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
/** How long a caller with old metadata waits for new metadata. */
const STALE_WAIT_MS = 2000;
/**
 * The OAuth client lets waiting requests retry one by one after a failure. They
 * get the answer that just arrived, so a hang costs one timeout, not one each.
 */
const REUSE_ANSWER_MS = 1000;
const MAX_ISSUERS = 1000;

interface Entry {
	metadata: OAuthAuthorizationServerMetadata;
	fetchedAt: number;
	retryAt: number;
}

interface Answer {
	status: number;
	headers: Headers;
	body: string;
}

/**
 * Authorization server metadata, shared by every OAuth client in this process.
 * Each device has its own client (see DeviceSessionsService), and restoring a
 * session waits for this metadata even when the request never contacts the PDS.
 *
 * The client validates metadata before it stores it here, including that the
 * issuer is the one it asked, so a server can only write its own entry. Its
 * issuer check (on login and before every token refresh) asks for `no-cache`,
 * which skips this cache and its timeouts, then stores the new answer.
 */
export class OAuthMetadataCache {
	/** Least recently used first. */
	private readonly entries = new Map<string, Entry>();
	private readonly answers = new Map<string, Promise<Answer>>();

	/** Store for a client that restores saved sessions. */
	readonly forSessions = this.store(SESSION_MAX_AGE_MS, MAX_STALE_MS);

	/** Store for the client that starts a login: never older than before. */
	readonly forLogin = this.store(LOGIN_MAX_AGE_MS, 0);

	/** `fetch` for the OAuth clients; only cacheable metadata GETs differ. */
	readonly fetch: typeof globalThis.fetch = async (input, init) => {
		if (!(input instanceof Request) || init || !isMetadata(input)) {
			return globalThis.fetch(input, init);
		}
		if (input.cache === "no-cache") {
			const response = await globalThis.fetch(input);
			// A shared request that is still open is older than this answer.
			this.answers.delete(input.url);
			return response;
		}
		const asked = this.ask(input.url);
		let answer = await asked;
		// Once is enough: on a busy server, checks can finish all the time.
		if (this.answers.get(input.url) !== asked) {
			answer = await this.ask(input.url);
		}
		const { status, headers, body } = answer;
		return new Response(body || null, { status, headers });
	};

	/**
	 * Make the next read use a new answer, for the callback of a login. When the
	 * server does not answer, the metadata that the login started with remains.
	 */
	async renew(issuer: string): Promise<void> {
		if (!this.entries.has(issuer)) return;
		if (!(await isUnavailable(this.ask(metadataUrl(issuer))))) {
			this.entries.delete(issuer);
		}
	}

	private store(
		maxAgeMs: number,
		maxStaleMs: number,
	): AuthorizationServerMetadataCache {
		return {
			get: async (issuer) => {
				const entry = this.entries.get(issuer);
				if (!entry) return undefined;
				this.entries.delete(issuer);
				this.entries.set(issuer, entry);

				const age = nowMs() - entry.fetchedAt;
				if (age < maxAgeMs) return entry.metadata;
				if (age >= maxStaleMs) return undefined;
				if (nowMs() < entry.retryAt) return entry.metadata;

				const answer = this.ask(metadataUrl(issuer));
				if (await isUnavailable(answer, STALE_WAIT_MS)) {
					entry.retryAt = nowMs() + STALE_RETRY_MS;
					return entry.metadata;
				}
				// The server answered. The client reads that same answer through
				// `fetch`, then stores it when valid and fails when it is not.
				if (this.entries.get(issuer) === entry) this.entries.delete(issuer);
				return undefined;
			},
			set: async (issuer, metadata) => {
				this.entries.delete(issuer);
				this.entries.set(issuer, {
					metadata,
					fetchedAt: nowMs(),
					retryAt: 0,
				});
				if (this.entries.size > MAX_ISSUERS) {
					const oldest = this.entries.keys().next().value;
					if (oldest) this.entries.delete(oldest);
				}
			},
			del: async (issuer) => {
				this.entries.delete(issuer);
			},
		};
	}

	/** One request per URL at a time, whichever client asks. */
	private ask(url: string): Promise<Answer> {
		const current = this.answers.get(url);
		if (current) return current;
		const answer = request(url);
		this.answers.set(url, answer);
		const forget = () => {
			setTimeout(() => {
				if (this.answers.get(url) === answer) this.answers.delete(url);
			}, REUSE_ANSWER_MS).unref();
		};
		answer.then(forget, forget);
		return answer;
	}
}

const metadataUrl = (issuer: string): string =>
	new URL(AUTHORIZATION_SERVER_PATH, issuer).href;

async function isUnavailable(
	asked: Promise<Answer>,
	waitMs = FETCH_TIMEOUT_MS,
): Promise<boolean> {
	try {
		const answer = await Promise.race([
			asked,
			new Promise<undefined>((resolve) => {
				setTimeout(() => resolve(undefined), waitMs).unref();
			}),
		]);
		return !answer || answer.status === 429 || answer.status >= 500;
	} catch {
		return true;
	}
}

function isMetadata(request: Request): boolean {
	if (request.method !== "GET") return false;
	const { pathname } = new URL(request.url);
	return (
		pathname === AUTHORIZATION_SERVER_PATH ||
		pathname === PROTECTED_RESOURCE_PATH
	);
}

async function request(url: string): Promise<Answer> {
	const response = await globalThis.fetch(url, {
		headers: { accept: "application/json" },
		redirect: "manual",
		// Covers the body too.
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	});
	return {
		status: response.status,
		headers: response.headers,
		body: await response.text(),
	};
}
