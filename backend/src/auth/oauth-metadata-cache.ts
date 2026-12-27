import { AsyncLocalStorage } from "node:async_hooks";
import {
	type AuthorizationServerMetadataCache,
	type OAuthAuthorizationServerMetadata,
	OAuthAuthorizationServerMetadataResolver,
	requestLocalLock,
	type RuntimeLock,
} from "@atproto/oauth-client-node";
import { nowMs } from "../common/time";

const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";
const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";

/** For a session whose token is still valid: it sends nothing to an endpoint. */
const READ_MAX_AGE_MS = 60 * 60 * 1000;
/** The OAuth client's own default. */
const LOGIN_MAX_AGE_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
/**
 * The OAuth client lets waiting requests retry one by one after a failure. They
 * get the answer that just arrived, so a hang costs one timeout, not one each.
 */
const REUSE_ANSWER_MS = 1000;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_SERVERS = 1000;

interface Entry {
	/** Missing after an invalid answer; its order still refuses older answers. */
	metadata: OAuthAuthorizationServerMetadata | undefined;
	askedAt: number;
	/** Orders requests, also within one millisecond. */
	order: number;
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
 * `fetch` fills the cache with what the client's own validation accepts,
 * including that the issuer is the origin it asked, so a server can only write
 * its own entry. The client's issuer check (on login and before every token
 * refresh) asks for `no-cache`: that always goes to the server.
 */
export class OAuthMetadataCache {
	/** By metadata URL, least recently used first. */
	private readonly entries = new Map<string, Entry>();
	private readonly answers = new Map<string, Promise<Answer>>();
	private readonly skipsCache = new AsyncLocalStorage<true>();
	private requests = 0;

	/** `network` sends every request of the OAuth clients. */
	constructor(
		private readonly network: typeof globalThis.fetch = (input, init) =>
			globalThis.fetch(input, init),
	) {}

	readonly forSessions = this.store(READ_MAX_AGE_MS);
	readonly forLogin = this.store(LOGIN_MAX_AGE_MS);

	/**
	 * The client holds this lock when it reads a session and, when needed,
	 * refreshes its token. It reads metadata in here only to refresh. A refresh
	 * token sent to an endpoint that moved can cost the device its session, and
	 * other devices keep this cache warm, so even a minute is too old here.
	 */
	readonly requestLock: RuntimeLock = (name, fn) =>
		requestLocalLock(name, () => this.withoutCache(fn));

	/** Ask the server for metadata, at most a second ago, to send it a token. */
	withoutCache<T>(callback: () => T): T {
		return this.skipsCache.run(true, callback);
	}

	/** `fetch` for the OAuth clients; only metadata GETs differ. */
	readonly fetch: typeof globalThis.fetch = async (input, init) => {
		if (!(input instanceof Request) || init || input.method !== "GET") {
			return this.network(input, init);
		}
		const { pathname } = new URL(input.url);
		const isServer = pathname === AUTHORIZATION_SERVER_PATH;
		if (!isServer && pathname !== PROTECTED_RESOURCE_PATH) {
			return this.network(input);
		}
		if (input.cache !== "no-cache") {
			return toResponse(await this.ask(input.url));
		}
		if (!isServer) return this.network(input);
		const answer = await this.request(input.url, input);
		// Any shared answer was asked for earlier.
		this.answers.delete(input.url);
		return toResponse(answer);
	};

	private store(maxAgeMs: number): AuthorizationServerMetadataCache {
		return {
			get: async (issuer) => {
				if (this.skipsCache.getStore()) return undefined;
				const url = new URL(AUTHORIZATION_SERVER_PATH, issuer).href;
				const entry = this.entries.get(url);
				if (entry?.metadata?.issuer !== issuer) return undefined;
				if (nowMs() - entry.askedAt >= maxAgeMs) return undefined;
				this.entries.delete(url);
				this.entries.set(url, entry);
				return entry.metadata;
			},
			// `fetch` stored it already, and knows when the server was asked.
			set: async () => {},
			del: async () => {},
		};
	}

	/** One request per URL at a time, whichever client asks. */
	private ask(url: string): Promise<Answer> {
		const current = this.answers.get(url);
		if (current) return current;
		const answer = this.request(url, url, {
			headers: { accept: "application/json" },
			redirect: "manual",
			// Covers the body too.
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		this.answers.set(url, answer);
		const forget = () => {
			setTimeout(() => {
				if (this.answers.get(url) === answer) this.answers.delete(url);
			}, REUSE_ANSWER_MS).unref();
		};
		answer.then(forget, forget);
		return answer;
	}

	private async request(
		url: string,
		...args: Parameters<typeof globalThis.fetch>
	): Promise<Answer> {
		const asked = { askedAt: nowMs(), order: ++this.requests };
		const answer = await readAnswer(await this.network(...args));
		const isServer = new URL(url).pathname === AUTHORIZATION_SERVER_PATH;
		const isTemporary = answer.status === 429 || answer.status >= 500;
		if (!isServer || isTemporary) return answer;

		const metadata = await validate(url, answer);
		// The server may have given a newer answer to a later request.
		if ((this.entries.get(url)?.order ?? 0) > asked.order) return answer;
		this.entries.delete(url);
		this.entries.set(url, { metadata, ...asked });
		if (this.entries.size > MAX_SERVERS) {
			const oldest = this.entries.keys().next().value;
			if (oldest) this.entries.delete(oldest);
		}
		return answer;
	}
}

/** The OAuth client's own checks, on an answer that is already here. */
async function validate(
	url: string,
	answer: Answer,
): Promise<OAuthAuthorizationServerMetadata | undefined> {
	const resolver = new OAuthAuthorizationServerMetadataResolver(
		{ get: () => undefined, set: () => {}, del: () => {} },
		async () => toResponse(answer),
		// The client refused an http issuer before it asked, outside development.
		{ allowHttpIssuer: true },
	);
	try {
		return await resolver.get(new URL(url).origin);
	} catch {
		return undefined;
	}
}

const toResponse = ({ status, headers, body }: Answer): Response =>
	new Response(body || null, { status, headers });

/** The client only reads the body of a 200 with JSON, so nor does this. */
async function readAnswer(response: Response): Promise<Answer> {
	const { status, headers } = response;
	const type = headers.get("content-type")?.split(";")[0].trim();
	const chunks: Uint8Array[] = [];
	const reader = response.body?.getReader();
	let size = 0;
	let isWanted = status === 200 && type === "application/json";
	while (reader && isWanted) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		size += value.byteLength;
		isWanted = size <= MAX_BODY_BYTES;
	}
	if (!isWanted) reader?.cancel().catch(() => {});
	const body = isWanted ? Buffer.concat(chunks).toString("utf8") : "";
	return { status, headers, body };
}
