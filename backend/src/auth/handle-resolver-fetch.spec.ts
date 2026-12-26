import { createRequire } from "node:module";
import { OAuthMetadataCache } from "./oauth-metadata-cache";

// The handle resolver swallows fetch errors and answers "no DID", and the other
// auth specs mock the OAuth client. So this loads the real fetch wrapper that
// the installed client uses, through the packages that depend on it.
const requireHere = createRequire(__filename);
const requireFromClient = createRequire(
	requireHere.resolve("@atproto/oauth-client-node"),
);
const requireFromResolver = createRequire(
	requireFromClient.resolve("@atproto-labs/handle-resolver-node"),
);
const { safeFetchWrap } = requireFromResolver("@atproto-labs/fetch-node") as {
	safeFetchWrap: (options?: { fetch: typeof fetch }) => typeof fetch;
};

describe("OAuth handle resolver fetch", () => {
	it.each([
		["by default", undefined],
		["through our metadata cache", { fetch: new OAuthMetadataCache().fetch }],
	])("runs its private-address check %s", async (_name, options) => {
		// The wrapper hands an undici Agent to Node's own fetch. When their
		// versions do not match, the Agent rejects the request before its DNS
		// lookup, so this message never appears. No network is needed.
		const error = await safeFetchWrap(options)("https://localhost/", {
			redirect: "error",
		}).catch((reason: unknown) => reason);

		expect(error).toMatchObject({
			cause: { message: "Hostname is not a public domain" },
		});
	});
});
