import { Agent } from "@atproto/api";
import { expect, it, vi } from "vitest";
import { pdsRequestError, withPdsWriteRateLimit } from "./pds-request-error";

it.each([429, 503])("finds status %s through OAuth error causes", (status) => {
	const error = new Error("unsafe details", {
		cause: {
			response: new Response(null, {
				status,
				headers: { "retry-after": "900" },
			}),
		},
	});
	expect(pdsRequestError(error)).toMatchObject({
		upstreamStatus: status,
		retrySeconds: 900,
	});
	expect(pdsRequestError(error)?.getStatus()).toBe(503);
});
it("ignores invalid credentials and cyclic causes", () => {
	expect(pdsRequestError({ status: 401 })).toBeUndefined();
	const error = new Error("cycle");
	error.cause = error;
	expect(pdsRequestError(error)).toBeUndefined();
});

it("maps a rate limit from the real XRPC client without repeating the write", async () => {
	const fetch = vi.fn(async () =>
		Response.json(
			{
				error: "RateLimitExceeded",
				message: "private upstream details",
			},
			{ status: 429, headers: { "retry-after": "900" } },
		),
	);
	const agent = new Agent(fetch);
	await expect(
		withPdsWriteRateLimit(() =>
			agent.com.atproto.repo.putRecord({
				repo: "did:plc:fixture",
				collection: "xyz.opnshelf.movie",
				rkey: "fixture",
				record: {},
				validate: false,
			}),
		),
	).rejects.toMatchObject({
		status: 429,
		retrySeconds: 900,
		response: {
			code: "PDS_WRITE_RATE_LIMITED",
			message: "Too many writes to your repository. Try again later.",
			error: "Too Many Requests",
		},
	});
	expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
	new Error("Rate Limit Exceeded"),
	Object.assign(new Error("PDS down"), { status: 503 }),
])("leaves non-429 write errors unchanged: %s", async (error) => {
	await expect(withPdsWriteRateLimit(() => Promise.reject(error))).rejects.toBe(
		error,
	);
});
