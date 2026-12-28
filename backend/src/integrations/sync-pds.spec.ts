import {
	IntegrationUnavailable,
	integrationFailure,
} from "./integration-error";
import { IntegrationRateLimiter } from "./integration-rate-limiter";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Agent } from "@atproto/api";
import { PdsRequestError } from "../common/pds-request-error";
import {
	PDS_RATE_LIMIT_POLICY,
	syncPdsFailure,
	syncPdsSession,
	syncPdsRequests,
} from "./sync-pds";
import { requireWatchSession } from "../privacy/watch-operation";
import { PopfeedSyncClient } from "../popfeed-sync/popfeed-sync.client";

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

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("classifies a raw Popfeed repository 503 as a provider-wide retry and releases its body", async () => {
	const response = new Response("unavailable", {
		status: 503,
		headers: { "retry-after": "120" },
	});
	if (!response.body) throw new Error("Expected a response body");
	const cancel = vi.spyOn(response.body, "cancel");
	transport.mockResolvedValue(response);
	const result = new PopfeedSyncClient().repository({
		did: "did:plc:unavailable-public",
		pds: "https://pds.fixture.test",
		timeZone: "UTC",
	});
	await expect(result).rejects.toMatchObject({
		status: 503,
		retrySeconds: 120,
	});
	await expect(result).rejects.toBeInstanceOf(IntegrationUnavailable);
	expect(cancel).toHaveBeenCalledOnce();
});

it("preserves an authenticated raw PDS 503 through the SDK wrapper", async () => {
	const response = new Response("unavailable", { status: 503 });
	const session = await syncPdsSession(
		{
			restore: async () => ({
				did: "did:plc:unavailable-authenticated",
				fetchHandler: async () => response,
			}),
		} as never,
		"did:plc:unavailable-authenticated",
	);
	const result = new Agent(session).com.atproto.repo
		.listRecords({
			repo: "did:plc:unavailable-authenticated",
			collection: "social.popfeed.feed.listItem",
		})
		.catch(integrationFailure);
	await vi.runAllTimersAsync();
	expect(await result).toBeInstanceOf(IntegrationUnavailable);
	expect(await result).toMatchObject({ status: 503, retrySeconds: 60 });
	expect(response.bodyUsed).toBe(true);
});

it("honors Retry-After on real Popfeed repository reads and blocks another run", async () => {
	transport.mockReset().mockImplementation(
		async () =>
			new Response(null, {
				status: 429,
				headers: { "retry-after": "900" },
			}),
	);
	const credential = {
		did: "did:plc:limited-popfeed",
		pds: "https://pds.fixture.test",
		timeZone: "UTC",
	};
	const client = new PopfeedSyncClient();
	await expect(client.repository(credential)).rejects.toMatchObject({
		status: 429,
		retrySeconds: 900,
	});
	await expect(client.repository({ ...credential })).rejects.toMatchObject({
		status: 429,
		retrySeconds: 900,
	});
	const restore = vi.fn();
	await expect(
		syncPdsSession({ restore }, credential.did),
	).rejects.toMatchObject({ status: 429, retrySeconds: 900 });
	expect(restore).not.toHaveBeenCalled();
	expect(transport).toHaveBeenCalledOnce();
});

it("serializes concurrent pages and shares request pacing across calls for an account", async () => {
	const queue = new IntegrationRateLimiter(PDS_RATE_LIMIT_POLICY);
	const starts: number[] = [];
	const request = async () => {
		starts.push(Date.now());
		return Response.json({});
	};
	const jobs = [
		queue.run("owner", request),
		queue.run("owner", request),
		queue.run("owner", request),
	];
	await vi.runAllTimersAsync();
	await Promise.all(jobs);
	expect(starts.map((time) => time - starts[0])).toEqual([0, 1100, 2200]);
});

it("stops already queued reads after a 429 and retains its cooldown across runs", async () => {
	const queue = new IntegrationRateLimiter(PDS_RATE_LIMIT_POLICY);
	const first = queue.run(
		"owner",
		async () =>
			new Response(null, { status: 429, headers: { "retry-after": "900" } }),
	);
	const request = vi.fn(async () => Response.json({}));
	const second = queue.run("owner", request);
	const results = await Promise.allSettled([first, second]);
	expect(results).toEqual([
		{
			status: "rejected",
			reason: expect.objectContaining({ retrySeconds: 900 }),
		},
		{
			status: "rejected",
			reason: expect.objectContaining({ retrySeconds: 900 }),
		},
	]);
	await expect(queue.run("owner", request)).rejects.toMatchObject({
		retrySeconds: 900,
	});
	expect(request).not.toHaveBeenCalled();
	await expect(queue.run("another-owner", request)).resolves.toBeInstanceOf(
		Response,
	);
	await vi.advanceTimersByTimeAsync(900_000);
	await expect(queue.run("owner", request)).resolves.toBeInstanceOf(Response);
});

it("paces authenticated Agent requests without mutating the SDK session or losing private fields", async () => {
	class Session {
		#did = "did:plc:paced-session";
		get did() {
			return this.#did;
		}
		fetchHandler = vi.fn(async () => Response.json({ records: [] }));
		getTokenInfo() {
			return { scope: this.#did };
		}
	}
	const original = new Session();
	const restore = vi.fn(async () => original);
	const session = await syncPdsSession({ restore } as never, original.did);
	expect(session.did).toBe(original.did);
	expect(await requireWatchSession(session).getTokenInfo()).toEqual({
		scope: original.did,
	});
	const request = new Agent(session).com.atproto.repo.listRecords({
		repo: original.did,
		collection: "social.popfeed.feed.listItem",
	});
	expect(original.fetchHandler).not.toHaveBeenCalled();
	await vi.runAllTimersAsync();
	await request;
	expect(original.fetchHandler).toHaveBeenCalledOnce();
});

it("preserves nested OAuth and XRPC failures as safe run-stopping errors", () => {
	const error = new Error("private upstream diagnostics", {
		cause: new PdsRequestError(429, 900),
	});
	expect(syncPdsFailure(error)).toMatchObject({
		status: 429,
		retrySeconds: 900,
	});
	expect((syncPdsFailure(error) as Error).message).not.toContain("private");
});

it("requires reconnection only when the saved session is missing", async () => {
	await expect(
		syncPdsSession({ restore: async () => undefined }, "missing-owner"),
	).rejects.toMatchObject({ status: 401 });
	const failure = new PdsRequestError(429, 900);
	await expect(
		syncPdsSession(
			{
				restore: async () => {
					throw failure;
				},
			},
			"limited-owner",
		),
	).rejects.toMatchObject({ status: 429, retrySeconds: 900 });
	const restore = vi.fn();
	await expect(
		syncPdsSession({ restore }, "limited-owner"),
	).rejects.toMatchObject({ retrySeconds: 900 });
	expect(restore).not.toHaveBeenCalled();
});

it("defers writes at the reserved hourly budget without making a request", async () => {
	const queue = new IntegrationRateLimiter(PDS_RATE_LIMIT_POLICY);
	const request = vi.fn(async () => Response.json({}));
	await queue.run("budget", request, 2499);
	const next = expect(queue.run("budget", request, 3)).rejects.toMatchObject({
		status: 429,
	});
	await vi.advanceTimersByTimeAsync(1100);
	await next;
	expect(request).toHaveBeenCalledOnce();
	await vi.advanceTimersByTimeAsync(3600_000);
	await queue.run("budget", request, 3);
	expect(request).toHaveBeenCalledTimes(2);
});

it("also reserves the daily budget across hourly windows", async () => {
	const queue = new IntegrationRateLimiter(PDS_RATE_LIMIT_POLICY);
	const request = vi.fn(async () => Response.json({}));
	for (let hour = 0; hour < 7; hour++) {
		await queue.run("daily", request, 2500);
		await vi.advanceTimersByTimeAsync(3600_000);
	}
	await expect(queue.run("daily", request, 3)).rejects.toMatchObject({
		status: 429,
	});
	expect(request).toHaveBeenCalledTimes(7);
});

it("stops queued requests after a successful response reports an exhausted budget", async () => {
	const queue = new IntegrationRateLimiter(PDS_RATE_LIMIT_POLICY);
	const reset = String(Date.now() / 1000 + 3600);
	await queue.run("headers", async () =>
		Response.json(
			{},
			{ headers: { "ratelimit-remaining": "0", "ratelimit-reset": reset } },
		),
	);
	const request = vi.fn();
	await expect(queue.run("headers", request)).rejects.toMatchObject({
		retrySeconds: 3600,
	});
	expect(request).not.toHaveBeenCalled();
});

it("charges every authenticated batch record, including conservative puts", async () => {
	const run = vi
		.spyOn(syncPdsRequests, "run")
		.mockImplementation(async (_did, request) => request());
	const original = {
		did: "did:plc:batch",
		fetchHandler: vi.fn(async () => Response.json({})),
	};
	const session = await syncPdsSession(
		{ restore: async () => original } as never,
		original.did,
	);
	await session.fetchHandler("/xrpc/com.atproto.repo.applyWrites", {
		method: "POST",
		body: JSON.stringify({
			writes: [
				{ $type: "com.atproto.repo.applyWrites#create" },
				{ $type: "com.atproto.repo.applyWrites#delete" },
			],
		}),
	});
	expect(run.mock.calls.at(-1)?.[2]).toBe(4);
	await session.fetchHandler("/xrpc/com.atproto.repo.putRecord", {
		method: "POST",
		body: "{}",
	});
	expect(run.mock.calls.at(-1)?.[2]).toBe(3);
});

it("reports malformed batch bodies as typed failures before sending them", async () => {
	vi.spyOn(syncPdsRequests, "run").mockImplementation(async (_did, request) =>
		request(),
	);
	const fetchHandler = vi.fn(async () => Response.json({}));
	const session = await syncPdsSession(
		{ restore: async () => ({ did: "fixture-batch", fetchHandler }) } as never,
		"fixture-batch",
	);
	for (const body of ["malformed", "{}", new Uint8Array([1])]) {
		expect(() =>
			session.fetchHandler("/xrpc/com.atproto.repo.applyWrites", {
				method: "POST",
				body,
			}),
		).toThrow("Your changes are preserved");
	}
	expect(fetchHandler).not.toHaveBeenCalled();
});

it("gives up on a repository that stops answering instead of holding the queue", async () => {
	const did = "did:plc:silent-repository";
	const fetchHandler = vi.fn(
		(_path: string, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
			}),
	);
	const session = await syncPdsSession(
		{ restore: vi.fn(async () => ({ did, fetchHandler })) } as never,
		did,
	);
	const request = (session.fetchHandler as (path: string) => Promise<Response>)(
		"/xrpc/com.atproto.repo.listRecords",
	).catch((error: unknown) => error);
	// Request pacing delays the start, so allow for it on top of the timeout.
	await vi.advanceTimersByTimeAsync(35_000);
	const failure = await request;
	expect(failure).toBeInstanceOf(IntegrationUnavailable);
	expect((failure as Error).message).toContain("could not be reached");
});

it("gives up on a session restore that never settles", async () => {
	const restore = vi.fn(() => new Promise<never>(() => undefined));
	const session = syncPdsSession(
		{ restore } as never,
		"did:plc:silent-restore",
	).catch((error: unknown) => error);
	await vi.advanceTimersByTimeAsync(31_000);
	expect(await session).toBeInstanceOf(IntegrationUnavailable);
});

it("gives up on a response whose body stalls after the headers arrived", async () => {
	const did = "did:plc:stalled-body";
	const fetchHandler = vi.fn(
		async (_path: string, init?: RequestInit) =>
			new Response(
				new ReadableStream({
					start(controller) {
						init?.signal?.addEventListener("abort", () =>
							controller.error(init.signal?.reason),
						);
					},
				}),
			),
	);
	const session = await syncPdsSession(
		{ restore: vi.fn(async () => ({ did, fetchHandler })) } as never,
		did,
	);
	const request = (session.fetchHandler as (path: string) => Promise<Response>)(
		"/xrpc/com.atproto.repo.listRecords",
	).catch((error: unknown) => error);
	await vi.advanceTimersByTimeAsync(35_000);
	expect(await request).toBeInstanceOf(IntegrationUnavailable);
});

it("hands back the whole body of a response that arrives in time", async () => {
	const did = "did:plc:complete-body";
	const session = await syncPdsSession(
		{
			restore: vi.fn(async () => ({
				did,
				fetchHandler: async () => Response.json({ records: [1] }),
			})),
		} as never,
		did,
	);
	const request = (session.fetchHandler as (path: string) => Promise<Response>)(
		"/xrpc/com.atproto.repo.listRecords",
	);
	await vi.runAllTimersAsync();
	expect(await (await request).json()).toEqual({ records: [1] });
});

it("keeps a rate limit's retry delay even when its body stalls", async () => {
	const did = "did:plc:stalled-limit";
	const session = await syncPdsSession(
		{
			restore: vi.fn(async () => ({
				did,
				fetchHandler: async () =>
					new Response(new ReadableStream(), {
						status: 429,
						headers: { "retry-after": "900" },
					}),
			})),
		} as never,
		did,
	);
	const request = (session.fetchHandler as (path: string) => Promise<Response>)(
		"/xrpc/com.atproto.repo.listRecords",
	).catch((error: unknown) => error);
	await vi.advanceTimersByTimeAsync(2_000);
	expect(await request).toMatchObject({ status: 429, retrySeconds: 900 });
});
