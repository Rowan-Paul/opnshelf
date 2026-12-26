import { PayloadTooLargeException } from "@nestjs/common";
import type { Response as UpstreamResponse } from "undici";
import { safeFetch } from "./safe-fetch";

/**
 * Read a public record from a user's PDS; null when there is none. The host
 * comes from the DID document, which a did:web user fully controls, so this
 * goes through safeFetch: a blocked host throws.
 */
export async function fetchPdsRecord(
	pds: string,
	did: string,
	collection: string,
	rkey: string,
	options: { allowHttp: boolean },
): Promise<unknown | null> {
	const url = new URL("/xrpc/com.atproto.repo.getRecord", pds);
	url.searchParams.set("repo", did);
	url.searchParams.set("collection", collection);
	url.searchParams.set("rkey", rkey);

	const response = await safeFetch(url, {
		allowHttp: options.allowHttp,
		signal: AbortSignal.timeout(5000),
	});

	if (!response.ok) {
		await discardBody(response);
		if (response.status === 400 || response.status === 404) {
			return null;
		}
		throw new Error(`PDS returned ${response.status}`);
	}

	const body = await readBodyWithLimit(response, 1_000_000);
	if (!body) throw new PayloadTooLargeException("PDS record is too large");
	const data = JSON.parse(body.toString("utf8")) as { value?: unknown };
	return data.value ?? null;
}

/**
 * Buffers a fetch body up to `limit` bytes. Returns `null` and cancels the
 * stream as soon as the body exceeds the limit, so an oversized upstream
 * response is never held in memory.
 */
export async function readBodyWithLimit(
	upstream: UpstreamResponse,
	limit: number,
): Promise<Buffer | null> {
	if (!upstream.body) {
		return Buffer.alloc(0);
	}

	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of upstream.body) {
		total += chunk.byteLength;
		if (total > limit) {
			// Leaving the loop early calls the iterator's return(), which
			// cancels the underlying stream.
			return null;
		}
		chunks.push(chunk);
	}

	return Buffer.concat(chunks);
}

export async function discardBody(upstream: UpstreamResponse): Promise<void> {
	try {
		await upstream.body?.cancel();
	} catch {
		// Nothing to release if the stream is already closed.
	}
}
