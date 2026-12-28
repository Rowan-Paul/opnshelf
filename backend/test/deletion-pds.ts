import { createHash } from "node:crypto";

type StoredRecord = { cid: string; value: Record<string, unknown> };
export type PdsCall = {
	did: string;
	/** Method name without its namespace, e.g. deleteRecord. */
	method: string;
	isPrivate: boolean;
	collection?: string;
	rkey?: string;
};

/** A CIDv1 (raw, sha-256): the client rejects a listing with anything else. */
function cidOf(value: unknown) {
	const bytes = Buffer.concat([
		Buffer.from([0x01, 0x55, 0x12, 0x20]),
		createHash("sha256").update(JSON.stringify(value)).digest(),
	]);
	const bits = [...bytes].map((b) => b.toString(2).padStart(8, "0")).join("");
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
	return `b${(bits.match(/.{1,5}/g) ?? [])
		.map((chunk) => alphabet[Number.parseInt(chunk.padEnd(5, "0"), 2)])
		.join("")}`;
}
const respond = (body: unknown, status = 200, headers?: HeadersInit) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});

/** An in-memory PDS holding several synthetic accounts, for account deletion.
 * It answers the way the reference PDS does for the few methods deletion uses,
 * and lets a test refuse a record, fail a call or act between two calls. */
export class DeletionPds {
	readonly repos = new Map<string, Map<string, StoredRecord>>();
	readonly spaces = new Map<string, Map<string, StoredRecord>>();
	/** `<collection>/<rkey>` the PDS answers 403 for, whoever owns it. */
	readonly refused = new Set<string>();
	readonly calls: PdsCall[] = [];
	/** Runs before a call is handled. A returned response replaces the answer. */
	before?: (call: PdsCall) => Promise<Response | undefined> | undefined;
	/** Runs after a record was deleted, before the PDS answers. */
	afterDelete?: (call: PdsCall) => Promise<void> | void;

	seed(did: string, collection: string, rkey: string, value: object = {}) {
		const repo = this.repos.get(did) ?? new Map<string, StoredRecord>();
		const record = { $type: collection, ...value };
		repo.set(`${collection}/${rkey}`, { cid: cidOf(record), value: record });
		this.repos.set(did, repo);
	}

	seedPrivate(did: string, type: string, collection: string, rkey: string) {
		const uri = `at:space/${did}/${type}/self`;
		const space = this.spaces.get(uri) ?? new Map<string, StoredRecord>();
		const record = { $type: collection, rkey };
		space.set(`${collection}/${rkey}`, { cid: cidOf(record), value: record });
		this.spaces.set(uri, space);
	}

	/** Keys left in one collection, or in the whole repository. */
	left(did: string, collection = "") {
		return [...(this.repos.get(did)?.keys() ?? [])]
			.filter((key) => key.startsWith(collection && `${collection}/`))
			.sort();
	}

	leftPrivate(did: string) {
		return [...this.spaces]
			.filter(([uri]) => uri.startsWith(`at:space/${did}/`))
			.flatMap(([, records]) => [...records.keys()])
			.sort();
	}

	/** What AuthService.restore returns, as far as deletion is concerned. */
	session(did: string, scope: string) {
		return {
			did,
			getTokenInfo: async () => ({ scope }),
			fetchHandler: async (path: string, init?: RequestInit) =>
				this.handle(
					did,
					path,
					init?.body ? await new Response(init.body).text() : undefined,
				),
		};
	}

	async handle(did: string, path: string, body?: string): Promise<Response> {
		const url = new URL(path, "http://pds.test");
		const params: Record<string, string> = body
			? JSON.parse(body)
			: Object.fromEntries(url.searchParams);
		const isPrivate = url.pathname.includes(".space.");
		const method = url.pathname.split(".").at(-1) ?? "";
		const { collection, rkey } = params;
		const call = { did, method, isPrivate, collection, rkey };
		this.calls.push(call);
		const injected = await this.before?.(call);
		if (injected) return injected;

		if (method === "getSpace")
			return this.spaces.has(params.space)
				? respond({ policy: { $type: "com.atproto.personalspace.policy" } })
				: respond({ error: "SpaceNotFound" }, 400);
		if (params.repo !== did) return respond({ error: "InvalidRequest" }, 400);
		const records =
			(isPrivate
				? this.spaces.get(params.space)
				: this.repos.get(params.repo)) ?? new Map<string, StoredRecord>();
		const base = isPrivate ? `${params.space}/${did}` : `at://${did}`;
		const key = `${collection}/${rkey}`;
		const record = records.get(key);
		switch (method) {
			case "listRecords": {
				const all = [...records]
					.filter(([k]) => k.startsWith(`${collection}/`))
					.map(([k, r]) => ({
						...r,
						uri: `${base}/${k}`,
						collection,
						rkey: k.slice(collection.length + 1),
					}))
					.sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
					.filter((r) => !params.cursor || r.rkey > params.cursor);
				const page = all.slice(0, Number(params.limit ?? 50));
				return respond({
					records: page,
					cursor: page.length < all.length ? page.at(-1)?.rkey : undefined,
				});
			}
			case "getRecord":
				return record
					? respond({ uri: `${base}/${key}`, ...record })
					: respond(
							{ error: "RecordNotFound", message: "Could not locate record" },
							400,
						);
			case "applyWrites": {
				// Applied whole or not at all.
				const writes = JSON.parse(body ?? "{}").writes as {
					collection: string;
					rkey: string;
				}[];
				const keys = writes.map((w) => `${w.collection}/${w.rkey}`);
				if (keys.some((k) => this.refused.has(k)))
					return respond({ error: "Forbidden", message: "Not allowed" }, 403);
				if (keys.some((k) => !records.has(k)))
					return respond({ error: "InvalidRequest" }, 400);
				for (const k of keys) records.delete(k);
				for (const write of writes)
					await this.afterDelete?.({ ...call, ...write });
				return respond({});
			}
			case "deleteRecord":
				if (this.refused.has(key))
					return respond({ error: "Forbidden", message: "Not allowed" }, 403);
				records.delete(key);
				await this.afterDelete?.(call);
				return respond({});
			default:
				throw new Error(`Unexpected PDS method ${method}`);
		}
	}
}

export const rateLimited = (seconds: number) =>
	respond({ error: "RateLimitExceeded" }, 429, {
		"retry-after": String(seconds),
	});
export const pdsError = (status: number, error = "InternalServerError") =>
	respond({ error, message: error }, status);
