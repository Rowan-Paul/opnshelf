import {
	type DidCache,
	DidResolver,
	DidWebResolver,
	PoorlyFormattedDidError,
} from "@atproto/identity";
import { discardBody, readBodyWithLimit } from "./pds-public-read";
import { safeFetch, type SafeFetch } from "./safe-fetch";

const RESOLVE_TIMEOUT_MS = 3000;
const MAX_DID_DOCUMENT_BYTES = 64 * 1024;
const DID_WEB_HOST = /^did:web:([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;

/**
 * The library fetches a did:web document from whatever host the DID names. The
 * account's owner picks that host, so it goes through safeFetch here. AT
 * Protocol allows no path, and a port only on localhost.
 */
class SafeDidWebResolver extends DidWebResolver {
	constructor(private readonly fetch: SafeFetch) {
		super(RESOLVE_TIMEOUT_MS);
	}

	override async resolveNoCheck(did: string): Promise<unknown> {
		const host = DID_WEB_HOST.exec(did)?.[1];
		if (!host) throw new PoorlyFormattedDidError(did);
		const response = await this.fetch(`https://${host}/.well-known/did.json`, {
			maxRedirects: 0,
			signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
			headers: { accept: "application/did+ld+json,application/json" },
		});
		if (!response.ok) {
			await discardBody(response);
			return null;
		}
		const body = await readBodyWithLimit(response, MAX_DID_DOCUMENT_BYTES);
		if (!body) throw new Error(`DID document of ${did} is too large`);
		return JSON.parse(body.toString("utf8"));
	}
}

/** Resolves a DID chosen by a user without reaching private hosts. */
export function createSafeDidResolver(
	plcUrl: string | undefined,
	{
		didCache,
		fetch = safeFetch,
	}: { didCache?: DidCache; fetch?: SafeFetch } = {},
): DidResolver {
	const resolver = new DidResolver({
		plcUrl,
		didCache,
		timeout: RESOLVE_TIMEOUT_MS,
	});
	resolver.methods.set("web", new SafeDidWebResolver(fetch));
	return resolver;
}
