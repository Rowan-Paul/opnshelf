/** Run only against a disposable reference Spaces PDS with local PLC.
 * Account passwords and bearer tokens are generated/consumed in memory and never logged.
 * This checks wire compatibility, not the separate OAuth browser consent flow. */
import assert from "node:assert/strict";
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	randomBytes,
	randomUUID,
	sign,
} from "node:crypto";
import {
	buildOAuthScope,
	CORE_GRANTED_SCOPES,
	CORE_PERMISSION_SET_SCOPE,
	includesOAuthCapabilities,
	includesWatchSpaceGrant,
} from "../src/auth/oauth-scopes";
import { isAtprotoRecordMissingError } from "../src/common/atproto-record-errors";
import {
	WatchMigrationPds,
	type WatchOAuthSession,
} from "../src/privacy/watch-migration-pds";
import {
	PRIVACY_CATEGORIES,
	privacyRepositoryConfig,
} from "../src/privacy/privacy-category";
import {
	CONTENT_BATCH_SIZE,
	moveContentBatch,
} from "../src/privacy/content-privacy-batch";
import {
	createWatchAgent,
	watchOperation,
} from "../src/privacy/watch-operation";
import type { WatchMoveReceipt } from "../src/privacy/watch-record-migration";

async function main() {
	const base = process.env.PRIVACY_REFERENCE_PDS_URL ?? "http://127.0.0.1:3203";
	assert(
		["127.0.0.1", "localhost"].includes(new URL(base).hostname),
		"Disposable local PDS only",
	);
	let account: { did: string; accessJwt?: string };
	let oauth:
		| { sub: string; access_token: string; scope: string; privateKey: string }
		| undefined;
	if (process.env.PRIVACY_REFERENCE_SESSION_STDIN === "1") {
		const chunks: Buffer[] = [];
		for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
		oauth = JSON.parse(Buffer.concat(chunks).toString());
		assert(
			oauth &&
				typeof oauth.sub === "string" &&
				typeof oauth.access_token === "string" &&
				typeof oauth.privateKey === "string",
		);
		account = { did: oauth.sub };
	} else {
		const create = await fetch(
			`${base}/xrpc/com.atproto.server.createAccount`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					handle: `p${randomBytes(5).toString("hex")}.test`,
					email: `privacy-${Date.now()}@example.com`,
					password: randomBytes(24).toString("base64url"),
				}),
				signal: AbortSignal.timeout(15000),
			},
		);
		account = await create.json();
		assert(
			create.ok &&
				typeof account.did === "string" &&
				typeof account.accessJwt === "string",
			`Synthetic account creation failed: ${create.status}`,
		);
	}
	const did = account.did;
	if (oauth)
		assert(
			includesOAuthCapabilities(
				oauth.scope,
				{ watchPrivacyEnabled: true },
				did,
			),
			"Reference token must satisfy the app callback capability check",
		);
	const key = oauth ? createPrivateKey(oauth.privateKey) : undefined;
	const jwk = key ? createPublicKey(key).export({ format: "jwk" }) : undefined;
	let nonce: string | undefined;
	const authenticatedFetch = async (path: string, init?: RequestInit) => {
		const url = new URL(path, base);
		for (let attempt = 0; attempt < 3; attempt++) {
			const headers = new Headers(init?.headers);
			if (oauth && key && jwk) {
				const encode = (value: unknown) =>
					Buffer.from(JSON.stringify(value)).toString("base64url");
				const input = `${encode({ typ: "dpop+jwt", alg: "ES256", jwk })}.${encode({ jti: randomUUID(), htm: (init?.method ?? "GET").toUpperCase(), htu: (process.env.PRIVACY_REFERENCE_PUBLIC_ORIGIN ?? url.origin) + url.pathname, iat: Math.floor(Date.now() / 1000), ath: createHash("sha256").update(oauth.access_token).digest("base64url"), ...(nonce ? { nonce } : {}) })}`;
				headers.set(
					"DPoP",
					`${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`,
				);
				headers.set("authorization", `DPoP ${oauth.access_token}`);
			} else headers.set("authorization", `Bearer ${account.accessJwt}`);
			const response = await fetch(url, {
				...init,
				headers,
				signal: init?.signal ?? AbortSignal.timeout(15000),
			});
			const nextNonce = response.headers.get("dpop-nonce");
			if (nextNonce) nonce = nextNonce;
			if (
				(response.status === 400 || response.status === 401) &&
				nextNonce &&
				attempt < 2
			)
				continue;
			return response;
		}
		throw new Error("Reference DPoP retry limit exceeded");
	};
	await checkBatchDelete({
		did,
		getTokenInfo: async () => ({
			scope: oauth?.scope ?? privacyRepositoryConfig("watches").scope,
		}),
		fetchHandler: authenticatedFetch,
	});
	await checkConcurrentMove({
		did,
		getTokenInfo: async () => ({
			scope:
				oauth?.scope ?? privacyRepositoryConfig("lists", "smoke-list").scope,
		}),
		fetchHandler: authenticatedFetch,
	});
	for (const category of PRIVACY_CATEGORIES) {
		const config = privacyRepositoryConfig(
			category,
			category === "lists" ? "smoke-list" : undefined,
		);
		if (oauth)
			assert(
				includesWatchSpaceGrant(oauth.scope, config.scope, did),
				`Missing reference grant for ${category}`,
			);
		const session = {
			did,
			getTokenInfo: async () => ({ scope: oauth?.scope ?? config.scope }),
			fetchHandler: authenticatedFetch,
		};
		const pds = new WatchMigrationPds(did, session, undefined, config);
		await pds.assertPrivate();
		for (const collection of config.collections) {
			const ref = { collection, rkey: "3mxclabc36s2i" };
			const value = {
				$type: collection,
				test: "disposable",
				extension: { preserve: true },
			};
			const result = await session.fetchHandler(
				"/xrpc/com.atproto.repo.putRecord",
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						repo: did,
						...ref,
						record: value,
						validate: false,
					}),
				},
			);
			assert(result.ok, `Public seed failed: ${result.status}`);
			const source = await pds.readPublic(ref);
			assert(source);
			await pds.createPrivate(ref, source);
			assert.deepEqual(await pds.readPrivate(ref), source);
			await pds.deletePublic(ref, source.cid);
			assert.equal(await pds.readPublic(ref), undefined);
			const page = await pds.list(collection, true);
			assert(
				page.records.some(
					(record) => record.rkey === ref.rkey && record.cid === source.cid,
				),
			);
			await watchOperation.run(
				{
					did,
					visibility: "private",
					signal: AbortSignal.timeout(30000),
					repository: config,
				},
				async () => {
					const agent = createWatchAgent(session);
					const updated = { ...value, test: "updated" };
					const put = await agent.com.atproto.repo.putRecord({
						repo: did,
						...ref,
						record: updated,
						validate: false,
					});
					const uri = `${pds.space}/${did}/${ref.collection}/${ref.rkey}`;
					assert.equal(put.data.uri, uri);
					const read = await agent.com.atproto.repo.getRecord({
						repo: did,
						...ref,
					});
					assert.equal(read.data.uri, uri);
					assert.deepEqual(read.data.value, updated);
					await agent.com.atproto.repo.applyWrites({
						repo: did,
						validate: false,
						writes: [
							{ $type: "com.atproto.repo.applyWrites#update", ...ref, value },
						],
					});
				},
			);
			const privateRecord = await pds.readPrivate(ref);
			assert(privateRecord);
			await pds.createPublic(ref, privateRecord);
			assert.deepEqual(await pds.readPublic(ref), privateRecord);
			await pds.deletePrivate(ref, privateRecord.cid);
			assert.equal(await pds.readPrivate(ref), undefined);
			await pds.deletePublic(ref, privateRecord.cid);
			console.log(
				`PASS reference ${collection}: copy, verify, private put/get/applyWrites, publish, standard delete`,
			);
		}
	}
}
/** Removing a season or show relies on a delete batch being applied whole or not
 * at all, and on deleting a missing record alone counting as success. */
async function checkBatchDelete(session: WatchOAuthSession) {
	const { did } = session;
	const collection = "xyz.opnshelf.episode";
	const keys = Array.from({ length: 200 }, (_, i) => `batch-${i}`);
	const deletes = (rkeys: string[]) => ({
		repo: did,
		writes: rkeys.map((rkey) => ({
			$type: "com.atproto.repo.applyWrites#delete" as const,
			collection,
			rkey,
		})),
	});
	const pds = new WatchMigrationPds(did, session);
	await pds.assertPrivate();
	for (const visibility of ["public", "private"] as const) {
		await watchOperation.run(
			{ did, visibility, signal: AbortSignal.timeout(60000) },
			async () => {
				const { repo } = createWatchAgent(session).com.atproto;
				await repo.applyWrites({
					repo: did,
					validate: false,
					writes: keys.map((rkey) => ({
						$type: "com.atproto.repo.applyWrites#create" as const,
						collection,
						rkey,
						value: { $type: collection, test: "disposable" },
					})),
				});
				await assert.rejects(
					repo.applyWrites(deletes([...keys.slice(1), "batch-missing"])),
				);
				for (const rkey of [keys[1], keys[199]])
					await repo.getRecord({ repo: did, collection, rkey });
				await repo.applyWrites(deletes(keys));
				const left = await pds.list(collection, visibility === "private");
				assert.equal(left.records.length, 0);
				await repo
					.deleteRecord({ repo: did, collection, rkey: keys[0] })
					.catch((error: unknown) =>
						assert(isAtprotoRecordMissingError(error), String(error)),
					);
			},
		);
		console.log(
			`PASS reference ${visibility} batch delete: 200 at once, all or nothing, missing is success`,
		);
	}
}
/** A category change moves a List and its items in batches, with several
 * creates and conditional deletes on one repository at the same time. */
async function checkConcurrentMove(session: WatchOAuthSession) {
	const { did } = session;
	const scope = { category: "lists", listRkey: "smoke-list" };
	const pds = new WatchMigrationPds(
		did,
		session,
		undefined,
		privacyRepositoryConfig("lists", scope.listRkey),
	);
	await pds.assertPrivate();
	const list = {
		collection: "xyz.opnshelf.list" as const,
		rkey: scope.listRkey,
	};
	const items = Array.from({ length: 2 * CONTENT_BATCH_SIZE - 1 }, (_, i) => ({
		collection: "xyz.opnshelf.list.item" as const,
		rkey: `concurrent-${i}`,
	}));
	const refs = [list, ...items];
	for (const ref of refs)
		await pds.createPublic(ref, {
			cid: "",
			value: { $type: ref.collection, listRkey: scope.listRkey, key: ref.rkey },
		});
	const original = await Promise.all(refs.map((ref) => pds.readPublic(ref)));
	assert(original.every(Boolean));
	for (const target of ["private", "public"] as const) {
		const receipts = new Map<string, WatchMoveReceipt>();
		const journal = {
			assertDirection: async () => undefined,
			load: async (ref: { rkey: string }) => receipts.get(ref.rkey),
			recordVerifiedCopy: async (receipt: WatchMoveReceipt) => {
				receipts.set(receipt.rkey, receipt);
			},
		};
		for (let i = 0; i < refs.length; i += CONTENT_BATCH_SIZE)
			assert.deepEqual(
				await moveContentBatch(
					refs.slice(i, i + CONTENT_BATCH_SIZE),
					scope,
					target,
					pds,
					journal,
				),
				[],
			);
		const [from, to] =
			target === "private"
				? [pds.readPublic.bind(pds), pds.readPrivate.bind(pds)]
				: [pds.readPrivate.bind(pds), pds.readPublic.bind(pds)];
		assert.deepEqual(await Promise.all(refs.map(to)), original);
		assert((await Promise.all(refs.map(from))).every((record) => !record));
		console.log(
			`PASS reference concurrent move to ${target}: ${refs.length} records, ${CONTENT_BATCH_SIZE} at a time, same CIDs`,
		);
	}
	for (const [i, ref] of refs.entries())
		await pds.deletePublic(ref, original[i]?.cid ?? "");
}
if (process.argv.includes("--scope")) {
	const scope = buildOAuthScope({ watchPrivacyEnabled: true });
	// A PDS that cannot look up the Core permission set offline gets its contents.
	process.stdout.write(
		process.argv.includes("--expand-core")
			? scope.replace(CORE_PERMISSION_SET_SCOPE, CORE_GRANTED_SCOPES.join(" "))
			: scope,
	);
} else {
	void main().catch((error) => {
		console.error(
			error instanceof Error ? error.message : "Reference smoke failed",
		);
		process.exitCode = 1;
	});
}
