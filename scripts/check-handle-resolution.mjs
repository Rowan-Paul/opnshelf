// Live check: run with the same Node binary as the backend.
// Resolves a handle that only has an HTTPS proof through the real OAuth client.
// A handle with a DNS proof would pass even when the client's HTTPS fetch fails.
import assert from "node:assert/strict";
import { resolveTxt } from "node:dns/promises";
import { createRequire } from "node:module";

const require = createRequire(new URL("../backend/package.json", import.meta.url));
const { NodeOAuthClient } = require("@atproto/oauth-client-node");
const handle = "rowanpaul.opnshelf.social";

// Only a definite "no record" counts. After a timeout, the client's own lookup
// could still find a DNS proof and hide a broken HTTPS fetch.
const records = await resolveTxt(`_atproto.${handle}`).catch((error) => {
	if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
	throw error;
});
assert(
	!records.some((chunks) => chunks.join("").startsWith("did=")),
	`${handle} has a DNS proof, so it no longer tests HTTPS resolution`,
);

// Read the proof with plain fetch first, so an outage of its host is not
// mistaken for a broken OAuth client.
const proof = await fetch(`https://${handle}/.well-known/atproto-did`, {
	signal: AbortSignal.timeout(10_000),
});
assert(proof.ok, `${handle} answered ${proof.status}; its host may be down`);
const did = (await proof.text()).trim();

const store = { get: async () => undefined, set: async () => {}, del: async () => {} };
const redirectUri = "http://127.0.0.1:3001/auth/callback";
const client = new NodeOAuthClient({
	clientMetadata: {
		client_id: `http://localhost?redirect_uri=${encodeURIComponent(redirectUri)}`,
		redirect_uris: [redirectUri],
		scope: "atproto",
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		application_type: "native",
		token_endpoint_auth_method: "none",
		dpop_bound_access_tokens: true,
	},
	stateStore: store,
	sessionStore: store,
	requestLock: (_key, run) => run(),
	allowHttp: true,
});
const identity = await client.identityResolver.resolve(handle);
assert.equal(identity.did, did);
console.log(`Node ${process.version}: resolved ${handle} over HTTPS`);
