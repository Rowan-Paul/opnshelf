import { createRequire } from "node:module";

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
	safeFetchWrap: () => typeof fetch;
};

describe("OAuth handle resolver fetch", () => {
	it("runs its private-address check on this Node.js version", async () => {
		// The wrapper hands an undici Agent to Node's own fetch. When their
		// versions do not match, the Agent rejects the request before its DNS
		// lookup, so this message never appears. No network is needed.
		const error = await safeFetchWrap()("https://localhost/", {
			redirect: "error",
		}).catch((reason: unknown) => reason);

		expect(error).toMatchObject({
			cause: { message: "Hostname is not a public domain" },
		});
	});
});
