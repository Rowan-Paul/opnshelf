import { NodeOAuthClient, requestLocalLock } from "@atproto/oauth-client-node";
import { pdsRequestError } from "../common/pds-request-error";
import { OAuthMetadataCache } from "./oauth-metadata-cache";

const ISSUER = "https://pds.example.test";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const METADATA_PATH = "/.well-known/oauth-authorization-server";
const HOUR = 60 * 60 * 1000;

const metadata = (
	issuer = ISSUER,
	tokenEndpoint = `${issuer}/oauth/token`,
) => ({
	issuer,
	authorization_endpoint: `${issuer}/oauth/authorize`,
	token_endpoint: tokenEndpoint,
	pushed_authorization_request_endpoint: `${issuer}/oauth/par`,
	require_pushed_authorization_requests: true,
	response_types_supported: ["code"],
	grant_types_supported: ["authorization_code", "refresh_token"],
	code_challenge_methods_supported: ["S256"],
	token_endpoint_auth_methods_supported: ["none"],
	dpop_signing_alg_values_supported: ["ES256"],
	client_id_metadata_document_supported: true,
});

/** Real clients over one cache, with only the network replaced. */
describe("OAuthMetadataCache", () => {
	const network = vi.fn<typeof fetch>();
	let cache: OAuthMetadataCache;
	let dpopJwk: Record<string, unknown>;

	const requests = (path = METADATA_PATH) =>
		network.mock.calls
			.map(([input, init]) =>
				input instanceof Request ? input : new Request(input, init),
			)
			.filter((request) => new URL(request.url).pathname === path);

	/** One client per device, as DeviceSessionsService builds them. */
	const device = ({
		issuer = ISSUER,
		expiresAt = "2100-01-01T00:00:00.000Z",
	} = {}) => {
		let saved: unknown = {
			dpopJwk,
			authMethod: { method: "none" },
			tokenSet: {
				iss: issuer,
				sub: DID,
				aud: `${issuer}/`,
				scope: "atproto",
				access_token: "access",
				refresh_token: "refresh",
				token_type: "DPoP",
				expires_at: expiresAt,
			},
		};
		return new NodeOAuthClient({
			clientMetadata: {
				client_id: "https://api.example.test/client.json",
				redirect_uris: ["https://api.example.test/auth/callback"],
				scope: "atproto",
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
				dpop_bound_access_tokens: true,
			},
			stateStore: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
			sessionStore: {
				get: async () => saved as never,
				set: async (_sub, session) => {
					saved = session;
				},
				del: async () => {
					saved = undefined;
				},
			},
			requestLock: requestLocalLock,
			plcDirectoryUrl: "https://plc.example.test",
			authorizationServerMetadataCache: cache.forSessions,
			fetch: cache.fetch,
		});
	};
	const restore = (client = device()) => client.restore(DID);
	const failure = (promise: Promise<unknown>) =>
		promise.then(
			() => undefined,
			(error: unknown) => error,
		);
	const settle = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
		await vi.advanceTimersByTimeAsync(ms);
		return promise;
	};

	beforeAll(async () => {
		const pair = await crypto.subtle.generateKey(
			{ name: "ECDSA", namedCurve: "P-256" },
			true,
			["sign", "verify"],
		);
		const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
			"jwk",
			pair.privateKey,
		);
		dpopJwk = { kty, crv, x, y, d, alg: "ES256", kid: "test" };
	});

	beforeEach(() => {
		vi.useFakeTimers({
			toFake: ["setTimeout", "clearTimeout", "Date", "Temporal"] as never,
		});
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			setTimeout(
				() => controller.abort(new DOMException("timeout", "TimeoutError")),
				ms,
			);
			return controller.signal;
		});
		vi.stubGlobal("fetch", network);
		network.mockReset();
		network.mockImplementation(async () => Response.json(metadata()));
		cache = new OAuthMetadataCache();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	const hang = () =>
		network.mockImplementation(
			(_input, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					);
				}),
		);

	it("asks once for all devices, also after the client's own 60 seconds", async () => {
		await Promise.all(Array.from({ length: 10 }, () => restore()));
		vi.advanceTimersByTime(HOUR - 1);
		await restore();

		expect(requests()).toHaveLength(1);
	});

	it("asks again after an hour", async () => {
		await restore();
		vi.advanceTimersByTime(HOUR);
		await Promise.all([restore(), restore()]);

		expect(requests()).toHaveLength(2);
	});

	it.each([
		["is unreachable", () => Promise.reject(new TypeError("fetch failed"))],
		["answers 503", async () => new Response("down", { status: 503 })],
		["answers 429", async () => new Response("slow", { status: 429 })],
	])(
		"uses old metadata for a day when the server %s",
		async (_name, answer) => {
			await restore();
			network.mockImplementation(answer);

			// Hourly use must not extend the day.
			for (let hour = 1; hour < 24; hour++) {
				vi.advanceTimersByTime(HOUR);
				await expect(restore()).resolves.toMatchObject({ did: DID });
			}
			vi.advanceTimersByTime(HOUR);

			expect(pdsRequestError(await failure(restore()))).toBeDefined();
		},
	);

	it("waits two seconds, once a minute, when a refetch hangs", async () => {
		await restore();
		hang();
		vi.advanceTimersByTime(HOUR);

		await settle(restore(), 2000);
		await restore();
		expect(requests()).toHaveLength(2);

		await vi.advanceTimersByTimeAsync(60_000);
		await settle(restore(), 2000);
		expect(requests()).toHaveLength(3);
	});

	it("stops using old metadata once the server gives another answer", async () => {
		await restore();
		vi.advanceTimersByTime(HOUR);
		network.mockImplementation(async () =>
			Response.json(metadata("https://other.example.test")),
		);
		await expect(restore()).rejects.toThrow();

		vi.advanceTimersByTime(2000);
		network.mockRejectedValue(new TypeError("fetch failed"));
		await expect(restore()).rejects.toThrow();
	});

	it("fails every waiting request after one timeout, then recovers", async () => {
		hang();
		const client = device();
		const waiting = Promise.all(
			[client, client, client, device()].map((c) => failure(restore(c))),
		);
		const errors = await settle(waiting, 5000);

		expect(requests()).toHaveLength(1);
		for (const error of errors) expect(pdsRequestError(error)).toBeDefined();

		network.mockImplementation(async () => Response.json(metadata()));
		vi.advanceTimersByTime(1000);
		await expect(restore(client)).resolves.toMatchObject({ did: DID });
	});

	it("does not remember a failed or invalid answer as metadata", async () => {
		for (const answer of [
			new Response("down", { status: 503 }),
			new Response("not json", {
				headers: { "content-type": "application/json" },
			}),
			Response.json(metadata("https://other.example.test")),
		]) {
			network.mockResolvedValueOnce(answer);
			await expect(restore()).rejects.toThrow();
			vi.advanceTimersByTime(1000);
		}
		await expect(restore()).resolves.toMatchObject({ did: DID });
		expect(requests()).toHaveLength(4);
	});

	it("keeps issuers apart and holds a bounded number of them", async () => {
		network.mockImplementation(async (input, init) =>
			Response.json(metadata(new URL(new Request(input, init).url).origin)),
		);
		const session = await restore();
		const other = await restore(
			device({ issuer: "https://evil.example.test" }),
		);
		expect(session.serverMetadata.issuer).toBe(ISSUER);
		expect(other.serverMetadata.issuer).toBe("https://evil.example.test");

		for (let i = 0; i < 1000; i++) {
			const issuer = `https://pds${i}.example.test`;
			await cache.forLogin.set(issuer as never, metadata(issuer) as never);
		}
		await vi.advanceTimersByTimeAsync(1000);
		await restore();
		expect(requests()).toHaveLength(3);
	});

	it("lets login reuse metadata for a minute and never use it stale", async () => {
		await restore();
		vi.advanceTimersByTime(59_999);
		expect(await cache.forLogin.get(ISSUER)).toBeDefined();
		vi.advanceTimersByTime(1);
		expect(await cache.forLogin.get(ISSUER)).toBeUndefined();
		expect(await cache.forSessions.get(ISSUER)).toBeDefined();
	});

	it("verifies the issuer over the network before a token refresh", async () => {
		await restore();
		const moved = `${ISSUER}/v2/token`;
		const tokenSignals: boolean[] = [];
		network.mockImplementation(async (input, init) => {
			const request = new Request(input, init);
			const { hostname, pathname } = new URL(request.url);
			if (hostname === "plc.example.test") {
				return Response.json({
					"@context": ["https://www.w3.org/ns/did/v1"],
					id: DID,
					service: [
						{
							id: "#atproto_pds",
							type: "AtprotoPersonalDataServer",
							serviceEndpoint: ISSUER,
						},
					],
				});
			}
			if (pathname === "/.well-known/oauth-protected-resource") {
				return Response.json({
					resource: ISSUER,
					authorization_servers: [ISSUER],
				});
			}
			if (pathname === METADATA_PATH) {
				return Response.json(metadata(ISSUER, moved));
			}
			vi.advanceTimersByTime(20_000);
			tokenSignals.push(request.signal.aborted);
			return Response.json({
				access_token: "new",
				refresh_token: "new-refresh",
				token_type: "DPoP",
				scope: "atproto",
				sub: DID,
				expires_in: 3600,
			});
		});

		await restore(device({ expiresAt: "2020-01-01T00:00:00.000Z" }));

		expect(requests().map((request) => request.cache)).toEqual([
			"default",
			"no-cache",
		]);
		expect(requests("/.well-known/oauth-protected-resource")).toHaveLength(1);
		expect(requests("/oauth/token")).toHaveLength(1);
		expect(tokenSignals).toEqual([false]);
		// The answer of the check replaces the shared metadata.
		const session = await restore();
		expect(session.serverMetadata.token_endpoint).toBe(moved);
	});

	it("refuses a refresh with cached metadata while the server is down", async () => {
		await restore();
		network.mockRejectedValue(new TypeError("fetch failed"));

		await expect(
			restore(device({ expiresAt: "2020-01-01T00:00:00.000Z" })),
		).rejects.toThrow();
		expect(requests("/oauth/token")).toHaveLength(0);
	});

	it("does not let an older answer replace that of an issuer check", async () => {
		let answerLate: (response: Response) => void = () => {};
		network.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answerLate = resolve;
				}),
		);
		const waiting = restore();
		await vi.advanceTimersByTimeAsync(0);
		const moved = `${ISSUER}/v2/token`;
		network.mockImplementation(async () =>
			Response.json(metadata(ISSUER, moved)),
		);
		await cache.fetch(
			new Request(ISSUER + METADATA_PATH, { cache: "no-cache" }),
		);
		answerLate(Response.json(metadata()));

		expect((await waiting).serverMetadata.token_endpoint).toBe(moved);
		expect((await restore()).serverMetadata.token_endpoint).toBe(moved);
	});

	it("renews metadata for a callback, and keeps it when that fails", async () => {
		await restore();
		await vi.advanceTimersByTimeAsync(1000);
		network.mockRejectedValueOnce(new TypeError("fetch failed"));
		await cache.renew(ISSUER);
		await restore();
		expect(requests()).toHaveLength(2);

		await vi.advanceTimersByTimeAsync(1000);
		const moved = `${ISSUER}/v2/token`;
		network.mockImplementation(async () =>
			Response.json(metadata(ISSUER, moved)),
		);
		await cache.renew(ISSUER);
		expect((await restore()).serverMetadata.token_endpoint).toBe(moved);
		expect(requests()).toHaveLength(3);
	});
});
