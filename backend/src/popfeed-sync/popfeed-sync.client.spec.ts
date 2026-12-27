import { Response as UndiciResponse } from "undici";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncPdsRequests } from "../integrations/sync-pds";

// The real URL guards, with the transport swapped out.
const transport = vi.hoisted(() => vi.fn());
vi.mock("../common/safe-fetch", async () => {
	const actual = await vi.importActual<typeof import("../common/safe-fetch")>(
		"../common/safe-fetch",
	);
	return {
		...actual,
		safeFetch: actual.createSafeFetch({ fetch: transport }),
	};
});

beforeEach(() => {
	transport.mockReset();
	vi.spyOn(syncPdsRequests, "run").mockImplementation(async (_did, request) =>
		request(),
	);
});
import {
	IntegrationError,
	IntegrationUnavailable,
	SyncSnapshotChanged,
} from "../integrations/integration-error";
import {
	type PopfeedCredential,
	PopfeedSyncClient,
} from "./popfeed-sync.client";

afterEach(() => {
	vi.restoreAllMocks();
});

/** A fake PDS whose commit revision the test controls. */
function pds(revisions: string[]) {
	let commits = 0;
	const fetch = vi.fn(async (href: string) => {
		const url = new URL(href);
		if (url.pathname.endsWith("com.atproto.sync.getLatestCommit")) {
			const rev = revisions[Math.min(commits, revisions.length - 1)];
			commits++;
			return Response.json({ cid: `cid-${rev}`, rev });
		}
		return Response.json({ records: [] });
	});
	transport.mockImplementation(fetch);
	const listings = () =>
		fetch.mock.calls.filter(([url]) =>
			new URL(url).pathname.endsWith("com.atproto.repo.listRecords"),
		).length;
	return { listings };
}

const credential = (): PopfeedCredential => ({
	did: "did:plc:fixture",
	pds: "https://pds.fixture.test",
	timeZone: "UTC",
});

it("reuses one repository read while the commit revision is unchanged", async () => {
	const { listings } = pds(["a"]);
	const client = new PopfeedSyncClient();
	const c = credential();
	await client.snapshot(c, { watches: true });
	await client.repository(c);
	await client.repository(c);
	expect(listings()).toBe(3);
});

it("reads again after the repository changes", async () => {
	// The first read is bracketed by "a"; the next check sees a write at "b".
	const { listings } = pds(["a", "a", "b"]);
	const client = new PopfeedSyncClient();
	const c = credential();
	await client.repository(c);
	await client.repository(c);
	expect(listings()).toBe(6);
	expect(c.read?.rev).toBe("b");
});

it("keeps each run's reads separate", async () => {
	const { listings } = pds(["a"]);
	const client = new PopfeedSyncClient();
	await client.repository(credential());
	await client.repository(credential());
	expect(listings()).toBe(6);
});

it("does not cache or return a snapshot that changed while it was read", async () => {
	pds(["a", "b"]);
	const client = new PopfeedSyncClient();
	const c = credential();
	await expect(client.snapshot(c, { watches: true })).rejects.toBeInstanceOf(
		IntegrationError,
	);
	expect(c.read).toBeUndefined();
});

it("never hands a writer a read the repository changed under", async () => {
	pds(["a", "b"]);
	const client = new PopfeedSyncClient();
	const c = credential();
	await expect(client.repository(c)).rejects.toBeInstanceOf(
		SyncSnapshotChanged,
	);
	expect(c.read).toBeUndefined();
});

it("yields between pages without caching a partial repository or reading more collections", async () => {
	const stop = new Error("yield requested");
	let requested = false;
	const fetch = vi.fn(async (href: string) => {
		const url = new URL(href);
		if (url.pathname.endsWith("com.atproto.sync.getLatestCommit"))
			return Response.json({ cid: "cid-a", rev: "a" });
		requested = true;
		return Response.json({
			records: [
				{
					uri: "at://did:plc:fixture/social.popfeed.feed.listItem/one",
					value: {},
				},
			],
			cursor: "more",
		});
	});
	transport.mockImplementation(fetch);
	const c = credential();
	const client = new PopfeedSyncClient();
	await expect(
		client.snapshot(c, {}, "lease", () => {
			if (requested) throw stop;
		}),
	).rejects.toBe(stop);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(c.read).toBeUndefined();
	requested = false;
	fetch.mockImplementation(async (href: string) =>
		new URL(href).pathname.endsWith("com.atproto.sync.getLatestCommit")
			? Response.json({ cid: "cid-a", rev: "a" })
			: Response.json({ records: [] }),
	);
	await client.snapshot(c);
	expect(c.read?.rev).toBe("a");
});

it.each([
	"http://169.254.169.254",
	"https://10.0.0.5",
	"https://backend.railway.internal",
	"https://localhost:2583",
])("never requests a repository at %s", async (host) => {
	const unguarded = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error());
	const client = new PopfeedSyncClient();
	await expect(
		client.repository({ ...credential(), pds: host }),
	).rejects.toBeInstanceOf(IntegrationUnavailable);
	expect(transport).not.toHaveBeenCalled();
	expect(unguarded).not.toHaveBeenCalled();
});

it("keeps the retry delay of a rate limited repository", async () => {
	// undici's own Response, as the real transport returns it.
	transport.mockResolvedValue(
		new UndiciResponse("slow down", {
			status: 429,
			headers: { "retry-after": "1234" },
		}),
	);
	await expect(
		new PopfeedSyncClient().repository(credential()),
	).rejects.toMatchObject({ status: 429, retrySeconds: 1234 });
});
