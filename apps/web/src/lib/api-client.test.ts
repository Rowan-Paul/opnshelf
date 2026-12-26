import {
	client,
	describeMutationFailure,
	integrationApiControllerStatus,
	notesControllerGetNote,
	privacyControllerChange,
	privacyControllerChangeAllLists,
	setSessionToken,
} from "@opnshelf/api";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
	it("stops sending a session token once it is cleared", async () => {
		const sent: (string | null)[] = [];
		vi.stubGlobal("fetch", async (request: Request) => {
			sent.push(request.headers.get("Authorization"));
			return Response.json({});
		});

		await client.get({ url: "/fixture" });
		setSessionToken("first");
		await client.get({ url: "/fixture" });
		// setConfig merges headers, so leaving the header out would keep the old one.
		setSessionToken(null);
		await client.get({ url: "/fixture" });
		setSessionToken("second");
		await client.get({ url: "/fixture" });
		setSessionToken(null);

		expect(sent).toEqual([null, "Bearer first", null, "Bearer second"]);
	});

	it("reads explicit JSON null from a 200 response", async () => {
		vi.stubGlobal(
			"fetch",
			async () =>
				new Response("null", {
					status: 200,
					headers: {
						"content-type": "application/json",
						"content-length": "4",
					},
				}),
		);

		const { data } = await notesControllerGetNote({
			path: { userDid: "did:plc:test" },
			query: { mediaType: "movie", mediaId: "603" },
		});

		expect(data).toBeNull();
	});

	it.each([
		["Network request failed", "Error", "network"],
		["Network request timed out", "TypeError", "timeout"],
		["private-token someone@example.com", "AbortError", "aborted"],
		["private-token someone@example.com", "TimeoutError", "timeout"],
		["Network request failed: private-token", "Error", "unknown"],
	])("reports categorical diagnostics for %s without sending raw text", async (message, name, reason) => {
		const error = Object.assign(new Error(message), { name });
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(error));
		let failure: unknown;
		try {
			await integrationApiControllerStatus({
				path: { provider: "trakt" },
				throwOnError: true,
			});
		} catch (caught) {
			failure = caught;
		}
		const report = describeMutationFailure(failure, ["trakt-sync", "status"]);
		expect(report?.properties).toMatchObject({
			failure_reason: reason,
			request_created: true,
			response_received: false,
		});
		expect(JSON.stringify(report)).not.toMatch(
			/private-token|someone@example.com/,
		);
	});

	it("distinguishes response parsing failures without reporting the response body", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				new Response("private-token someone@example.com", {
					headers: { "content-type": "application/json" },
				}),
			),
		);
		let failure: unknown;
		try {
			await client.get({ url: "/fixture", throwOnError: true });
		} catch (caught) {
			failure = caught;
		}
		const report = describeMutationFailure(failure, ["fixture"]);
		expect(report?.properties).toMatchObject({
			failure_reason: "unknown",
			request_created: true,
			response_received: true,
		});
		expect(JSON.stringify(report)).not.toMatch(
			/private-token|someone@example.com/,
		);
	});

	it("distinguishes failure before Request construction", async () => {
		let failure: unknown;
		try {
			await client.post({
				url: "/fixture",
				throwOnError: true,
				requestValidator: async () => {
					throw new Error("private-token someone@example.com");
				},
			});
		} catch (caught) {
			failure = caught;
		}
		const report = describeMutationFailure(failure, ["fixture"]);
		expect(report?.properties).toMatchObject({
			failure_reason: "unknown",
			request_created: false,
			response_received: false,
		});
		expect(JSON.stringify(report)).not.toMatch(
			/private-token|someone@example.com/,
		);
	});

	it.each([
		[privacyControllerChangeAllLists, "/users/me/privacy/lists/change-all"],
		[privacyControllerChange, "/users/me/privacy/change"],
	])("identifies a keyless privacy failure from its HTTP response (%#)", async (change, path) => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					Response.json(
						{ message: "private-token someone@example.com" },
						{ status: 400 },
					),
				),
		);
		const failure = await change({
			body: { category: "lists", visibility: "private" },
			throwOnError: true,
		}).catch((error: unknown) => error);

		const report = describeMutationFailure(failure, undefined);
		expect(report?.properties).toMatchObject({
			mutation_key: `POST ${path}`,
			$exception_fingerprint: `MutationFailedError: POST ${path} failed with HTTP 400`,
			http_status: 400,
			failure_reason: "http",
		});
		expect(JSON.stringify(report)).not.toMatch(
			/private-token|someone@example.com/,
		);
	});

	it("reports an HTTP error response without leaking its body", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(
				Response.json(
					{
						statusCode: 503,
						message: "private-token someone@example.com",
						body: "private request body",
					},
					{ status: 503 },
				),
			),
		);
		let failure: unknown;
		try {
			await client.post({ url: "/fixture", throwOnError: true });
		} catch (caught) {
			failure = caught;
		}
		const report = describeMutationFailure(failure, ["fixture"]);
		expect(report?.properties).toMatchObject({
			failure_reason: "http",
			http_status: 503,
			request_created: true,
			response_received: true,
		});
		expect(JSON.stringify(report)).not.toMatch(
			/private-token|someone@example.com|private request body/,
		);
	});
});
