import type { NodeSavedSessionStore } from "@atproto/oauth-client-node";
import { type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { mockEnvironment } from "../../test/env";
import { dbDateFromNow, dbNow, epochMs, nowMs } from "../common/time";
import type { PrismaService } from "../prisma/prisma.service";
import { AuthGuard } from "./auth.guard";
import type { AuthService } from "./auth.service";
import {
	DeviceSessionsService,
	LOCAL_READ_GRACE_MS,
	LOCAL_READ_MAX_TOKEN_AGE_MS,
	SESSION_SLIDE_MS,
} from "./device-sessions.service";
import { LocalRead } from "./local-read";
import { OAuthClientFactory } from "./oauth-client.factory";
import { OptionalAuthGuard } from "./optional-auth.guard";

vi.mock("../prisma/prisma.service", () => ({ PrismaService: vi.fn() }));

// These tests run the real OAuth client against a fake PDS: who refreshes, how
// often, and what a refusal does to the row is decided by that library.
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const PDS = "https://pds.test";
const UNCONFIRMED = { did: DID, session: undefined, unconfirmed: true };

interface Row {
	id: string;
	userDid: string;
	sessionData: string;
	kind: string;
	deviceId: string;
	deviceName: string | null;
	devicePlatform: string | null;
	expiresAt: Date;
	lastUsedAt: Date;
}

class Handlers {
	@LocalRead()
	read() {}

	pdsRead() {}
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

describe("local reads while the PDS confirms a session (ADR 0066)", () => {
	const rows = new Map<string, Row>();
	const pds = {
		answer: undefined as (() => Response | Promise<Response>) | undefined,
		usedTokens: [] as string[],
		revoked: [] as string[],
	};
	let sessions: DeviceSessionsService;
	let guard: AuthGuard;
	let dpopJwk: JsonWebKey;

	const prisma = {
		authSession: {
			findUnique: async ({ where }: { where: { id: string } }) => {
				const row = rows.get(where.id);
				return row ? { ...row } : null;
			},
			findFirst: async () => [...rows.values()][0] ?? null,
			findMany: async () => [],
			updateMany: async ({
				where,
				data,
			}: {
				where: { id: string };
				data: Partial<Row>;
			}) => {
				const row = rows.get(where.id);
				if (row) Object.assign(row, data);
				return { count: row ? 1 : 0 };
			},
			update: vi.fn(
				async ({
					where,
					data,
				}: {
					where: { id: string };
					data: Partial<Row>;
				}) => Object.assign(rows.get(where.id) as Row, data),
			),
			upsert: async ({
				where,
				create,
				update,
			}: {
				where: { id: string };
				create: Row;
				update: Partial<Row>;
			}) => {
				const row = rows.get(where.id);
				if (row) Object.assign(row, update);
				else rows.set(where.id, { ...create });
			},
			deleteMany: async ({ where }: { where: { id: string } }) => {
				rows.delete(where.id);
				return { count: 1 };
			},
		},
		$queryRaw: async ({ values }: { values: string[] }) => {
			const id = values[0] as string;
			return rows.delete(id) ? [{ id }] : [];
		},
		$transaction: vi.fn(async () => []),
	};

	const addSession = (
		id: string,
		tokenExpiresIn: number,
		overrides: Partial<Row> = {},
	) => {
		rows.set(id, {
			id,
			userDid: DID,
			kind: "oauth",
			sessionData: JSON.stringify({
				dpopJwk,
				authMethod: { method: "none" },
				tokenSet: {
					iss: PDS,
					sub: DID,
					aud: `${PDS}/`,
					scope: "atproto",
					refresh_token: `refresh-${id}`,
					access_token: `access-${id}`,
					token_type: "DPoP",
					expires_at: dbDateFromNow(tokenExpiresIn).toISOString(),
				},
			}),
			deviceId: `device-${id}`,
			deviceName: null,
			devicePlatform: null,
			expiresAt: dbDateFromNow(SESSION_SLIDE_MS),
			lastUsedAt: dbNow(),
			...overrides,
		});
	};
	const tokenOf = (id: string) =>
		JSON.parse(rows.get(id)?.sessionData ?? "{}").tokenSet;

	const contextFor = (
		id: string,
		handler: keyof Handlers = "read",
		method = "GET",
		headers: Record<string, string> = {},
	) => {
		const request: { user?: { did: string; session: unknown } } & Record<
			string,
			unknown
		> = { method, headers: { authorization: `Bearer ${id}`, ...headers } };
		const context = {
			switchToHttp: () => ({ getRequest: () => request }),
			getHandler: () => Handlers.prototype[handler],
		} as unknown as ExecutionContext;
		return { request, context };
	};
	const ask = async (...args: Parameters<typeof contextFor>) => {
		const { request, context } = contextFor(...args);
		await guard.canActivate(context);
		return request.user;
	};
	/** Leaves the token request open until the test answers it. */
	const holdPds = () => {
		let answer: (response: Response) => void = () => {};
		const held = new Promise<Response>((resolve) => {
			answer = resolve;
		});
		pds.answer = () => held;
		return answer;
	};
	const newTokens = () =>
		json({
			access_token: `access-new-${pds.usedTokens.length}`,
			refresh_token: `refresh-new-${pds.usedTokens.length}`,
			token_type: "DPoP",
			scope: "atproto",
			sub: DID,
			expires_in: 300,
		});
	const invalidGrant = () =>
		json({ error: "invalid_grant", error_description: "revoked" }, 400);
	/** Moves the monotonic clock only; the wall clock stays where it is. */
	const letGracePass = () => {
		const now = performance.now.bind(performance);
		vi.spyOn(performance, "now").mockImplementation(
			() => now() + LOCAL_READ_GRACE_MS,
		);
	};
	const remembered = () =>
		(sessions as unknown as { localReadGrace: Map<string, unknown> })
			.localReadGrace;
	const admit = (id: string) => sessions.admitLocalRead(rows.get(id) as Row);
	const settled = async (promise: Promise<unknown>) => {
		let done = false;
		const mark = () => {
			done = true;
		};
		promise.then(mark, mark);
		await new Promise((resolve) => setTimeout(resolve, 30));
		return done;
	};

	beforeAll(async () => {
		const pair = (await crypto.subtle.generateKey(
			{ name: "ECDSA", namedCurve: "P-256" },
			true,
			["sign", "verify"],
		)) as CryptoKeyPair;
		const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
			"jwk",
			pair.privateKey,
		);
		dpopJwk = { kty, crv, x, y, d, alg: "ES256", use: "sig" };
	});

	beforeEach(() => {
		rows.clear();
		Object.assign(pds, { answer: undefined, usedTokens: [], revoked: [] });
		vi.clearAllMocks();
		vi.stubGlobal(
			"fetch",
			async (input: string | URL | Request, init?: RequestInit) => {
				const request = new Request(input, init);
				const { pathname } = new URL(request.url);
				if (pathname === "/.well-known/oauth-authorization-server")
					return json({
						issuer: PDS,
						authorization_endpoint: `${PDS}/oauth/authorize`,
						token_endpoint: `${PDS}/oauth/token`,
						revocation_endpoint: `${PDS}/oauth/revoke`,
						pushed_authorization_request_endpoint: `${PDS}/oauth/par`,
						require_pushed_authorization_requests: true,
						response_types_supported: ["code"],
						grant_types_supported: ["authorization_code", "refresh_token"],
						code_challenge_methods_supported: ["S256"],
						token_endpoint_auth_methods_supported: ["none"],
						dpop_signing_alg_values_supported: ["ES256"],
						scopes_supported: ["atproto"],
						authorization_response_iss_parameter_supported: true,
						client_id_metadata_document_supported: true,
						protected_resources: [PDS],
					});
				if (pathname === "/.well-known/oauth-protected-resource")
					return json({ resource: PDS, authorization_servers: [PDS] });
				if (pathname.startsWith("/did"))
					return json({
						"@context": ["https://www.w3.org/ns/did/v1"],
						id: DID,
						alsoKnownAs: ["at://reader.test"],
						service: [
							{
								id: "#atproto_pds",
								type: "AtprotoPersonalDataServer",
								serviceEndpoint: PDS,
							},
						],
					});
				if (pathname.endsWith("resolveHandle")) return json({ did: DID });
				const form = new URLSearchParams(await request.text());
				if (pathname === "/oauth/revoke") {
					pds.revoked.push(form.get("token") ?? "");
					return json({});
				}
				if (pathname === "/oauth/token") {
					pds.usedTokens.push(form.get("refresh_token") ?? "");
					return pds.answer ? pds.answer() : newTokens();
				}
				throw new Error(`Unexpected request to ${pathname}`);
			},
		);
		const env = mockEnvironment({
			BACKEND_PUBLIC_URL: "http://127.0.0.1:3001",
			PDS_URL: PDS,
			HANDLE_RESOLVER_URL: PDS,
			PLC_DIRECTORY_URL: PDS,
			PORT: 3001,
			NODE_ENV: "test",
		});
		const database = prisma as unknown as PrismaService;
		sessions = new DeviceSessionsService(
			database,
			env,
			new OAuthClientFactory(database, env),
		);
		guard = new AuthGuard(sessions as unknown as AuthService, new Reflector());
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("serves reads at once and refreshes the token exactly once", async () => {
		addSession("phone", -60_000);
		const answer = holdPds();

		const users = await Promise.all(
			Array.from({ length: 25 }, () => ask("phone")),
		);
		expect(users).toEqual(Array.from({ length: 25 }, () => UNCONFIRMED));

		// A write in the same burst joins that refresh instead of starting one.
		const write = ask("phone", "pdsRead", "POST");
		expect(await settled(write)).toBe(false);
		await vi.waitFor(() => expect(pds.usedTokens).toHaveLength(1));
		answer(newTokens());
		expect((await write)?.session).toBeDefined();

		expect(pds.usedTokens).toEqual(["refresh-phone"]);
		expect(tokenOf("phone").refresh_token).toBe("refresh-new-1");
		await ask("phone");
		expect(pds.usedTokens).toHaveLength(1);
	});

	it("keeps writes and PDS reads waiting for the PDS", async () => {
		addSession("phone", -60_000);
		const answer = holdPds();
		const waiting = [
			ask("phone", "pdsRead"),
			ask("phone", "pdsRead", "POST"),
			// A misplaced @LocalRead() must not admit a write.
			ask("phone", "read", "POST"),
		];
		for (const request of waiting)
			request.catch(() => {
				/* asserted below */
			});
		expect(await settled(Promise.any(waiting))).toBe(false);

		answer(invalidGrant());
		for (const request of waiting)
			await expect(request).rejects.toThrow(UnauthorizedException);
	});

	it("ends a revoked session as soon as the PDS refuses the refresh", async () => {
		addSession("phone", -60_000);
		pds.answer = invalidGrant;

		await expect(ask("phone")).resolves.toEqual(UNCONFIRMED);
		await vi.waitFor(() => expect(rows.has("phone")).toBe(false));

		await expect(ask("phone")).rejects.toThrow(UnauthorizedException);
		await expect(ask("phone", "pdsRead", "POST")).rejects.toThrow(
			UnauthorizedException,
		);
		expect(pds.usedTokens).toHaveLength(1);
	});

	it("stops serving after the grace period when the PDS doesn't answer", async () => {
		addSession("phone", -60_000);
		const answer = holdPds();
		await ask("phone");

		letGracePass();
		const late = ask("phone");
		expect(await settled(late)).toBe(false);
		answer(newTokens());
		await expect(late).resolves.toMatchObject({ did: DID });
	});

	it("remembers a used grace period however many sessions follow", () => {
		vi.spyOn(sessions, "restoreBySession").mockReturnValue(
			new Promise(() => {
				/* a PDS that never answers */
			}),
		);
		addSession("phone", -60_000);
		const phone = rows.get("phone") as Row;
		expect(sessions.admitLocalRead(phone)).toBe("refreshing");
		letGracePass();
		for (let i = 0; i < 1_500; i++)
			sessions.admitLocalRead({ ...phone, id: `other-${i}` });
		expect(sessions.admitLocalRead(phone)).toBeUndefined();
	});

	it("gives a token no second grace period after a failed refresh", async () => {
		addSession("phone", -60_000);
		pds.answer = () => json({ error: "server_error" }, 503);
		await ask("phone");
		await vi.waitFor(() => expect(pds.usedTokens).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 20));

		// The same answer as before this change: temporary, and still signed in.
		await expect(ask("phone")).rejects.toMatchObject({ status: 503 });
		expect(rows.has("phone")).toBe(true);

		pds.answer = undefined;
		await expect(ask("phone")).resolves.toMatchObject({ did: DID });
		expect(tokenOf("phone").access_token).toMatch(/^access-new/);
	});

	it("still reads at once just under a day after the token expired", async () => {
		addSession("phone", -LOCAL_READ_MAX_TOKEN_AGE_MS + 5_000);
		holdPds();
		await expect(ask("phone")).resolves.toEqual(UNCONFIRMED);
	});

	it("waits for the PDS once when the token expired over a day ago", async () => {
		addSession("phone", -LOCAL_READ_MAX_TOKEN_AGE_MS - 1);
		const answer = holdPds();
		const reads = Promise.all([ask("phone"), ask("phone")]);
		expect(await settled(reads)).toBe(false);
		await vi.waitFor(() => expect(pds.usedTokens).toHaveLength(1));
		answer(newTokens());
		const confirmed = { did: DID, session: undefined };
		await expect(reads).resolves.toEqual([confirmed, confirmed]);

		await expect(ask("phone")).resolves.toEqual(confirmed);
		expect(pds.usedTokens).toEqual(["refresh-phone"]);
	});

	it("reads nothing when a session was revoked over a day ago", async () => {
		addSession("phone", -LOCAL_READ_MAX_TOKEN_AGE_MS - 1);
		pds.answer = () => json({ error: "server_error" }, 503);
		for (let i = 0; i < 2; i++)
			await expect(ask("phone")).rejects.toMatchObject({ status: 503 });

		pds.answer = invalidGrant;
		await expect(ask("phone")).rejects.toThrow(UnauthorizedException);
		expect(rows.has("phone")).toBe(false);
	});

	it("gives no grace period after a refresh a write was waiting for failed", async () => {
		addSession("phone", -60_000);
		pds.answer = () => json({ error: "server_error" }, 503);
		await expect(ask("phone", "pdsRead", "POST")).rejects.toMatchObject({
			status: 503,
		});

		const answer = holdPds();
		const read = ask("phone");
		expect(await settled(read)).toBe(false);
		answer(newTokens());
		await expect(read).resolves.toEqual({ did: DID, session: undefined });
		expect(remembered().size).toBe(0);
	});

	it("remembers a failure when a later restore needed no refresh", async () => {
		// The OAuth client refreshes 10 to 40 seconds early, at random.
		addSession("phone", 25_000);
		const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
		pds.answer = () => json({ error: "server_error" }, 503);
		await expect(ask("phone", "pdsRead")).rejects.toMatchObject({
			status: 503,
		});
		random.mockReturnValue(0);
		await expect(ask("phone", "pdsRead")).resolves.toMatchObject({ did: DID });
		expect(pds.usedTokens).toHaveLength(1);

		vi.useFakeTimers({ toFake: ["Date", "Temporal"], now: nowMs() + 30_000 });
		expect(admit("phone")).toBeUndefined();
	});

	it("forgets failures of sessions that ended, and only those", async () => {
		pds.answer = () => json({ error: "server_error" }, 503);
		const fail = async (id: string, overrides: Partial<Row> = {}) => {
			addSession(id, -60_000, overrides);
			await expect(ask(id, "pdsRead")).rejects.toMatchObject({ status: 503 });
		};
		await fail("other");
		// Someone else's session: only its key matters here, not its tokens.
		const others = remembered().get("other") as { userDid: string };
		others.userDid = "did:plc:someoneelse";

		await fail("signed-out");
		await sessions.revokeBySessionId("signed-out");
		expect([...remembered().keys()]).toEqual(["other"]);

		await fail("replaced");
		await fail("kept");
		sessions.evictAllExcept("kept", DID);
		expect([...remembered().keys()]).toEqual(["other", "kept"]);

		await fail("superseded");
		vi.spyOn(prisma.authSession, "findMany").mockResolvedValue([
			{ id: "superseded" },
		] as never);
		await sessions.stampDevice({
			sessionId: "kept",
			userDid: DID,
			deviceId: "install",
			name: null,
			platform: null,
		});
		expect([...remembered().keys()]).toEqual(["other", "kept"]);

		// What the OAuth client does when a PDS rejects the access token itself.
		await fail("dropped");
		const stores = sessions as unknown as {
			buildSessionStore: (slot: string) => NodeSavedSessionStore;
		};
		await stores.buildSessionStore("dropped").del(DID);
		expect([...remembered().keys()]).toEqual(["other", "kept"]);

		await fail("refused");
		pds.answer = invalidGrant;
		await expect(ask("refused", "pdsRead")).rejects.toThrow(
			UnauthorizedException,
		);
		expect([...remembered().keys()]).toEqual(["other", "kept"]);
	});

	it("forgets failures of tokens too old for a grace period", async () => {
		pds.answer = () => json({ error: "server_error" }, 503);
		addSession("old", -60_000);
		await expect(ask("old", "pdsRead")).rejects.toMatchObject({ status: 503 });

		vi.useFakeTimers({
			toFake: ["Date", "Temporal"],
			now: nowMs() + LOCAL_READ_MAX_TOKEN_AGE_MS,
		});
		addSession("new", -60_000);
		await expect(ask("new", "pdsRead")).rejects.toMatchObject({ status: 503 });
		expect([...remembered().keys()]).toEqual(["new"]);
	});

	it("does not bring back a session signed out during its refresh", async () => {
		addSession("phone", -60_000);
		const answer = holdPds();
		await ask("phone");
		await vi.waitFor(() => expect(pds.usedTokens).toHaveLength(1));

		await sessions.revokeBySessionId("phone");
		await expect(ask("phone")).rejects.toThrow(UnauthorizedException);
		answer(newTokens());

		await vi.waitFor(() => expect(pds.revoked).toEqual(["refresh-new-1"]));
		expect(rows.has("phone")).toBe(false);
		await expect(ask("phone")).rejects.toThrow(UnauthorizedException);
	});

	it("lets another device read while this one refreshes", async () => {
		addSession("phone", -60_000);
		addSession("laptop", 200_000);
		const answer = holdPds();
		await ask("phone");
		await expect(ask("laptop")).resolves.toMatchObject({ did: DID });

		await sessions.revokeBySessionId("laptop");
		await expect(ask("laptop")).rejects.toThrow(UnauthorizedException);
		answer(newTokens());
	});

	it("does not extend or rename a session the PDS hasn't confirmed", async () => {
		addSession("phone", -60_000, {
			lastUsedAt: dbDateFromNow(-2 * SESSION_SLIDE_MS),
		});
		const answer = holdPds();
		const headers = { "x-opnshelf-device": "other-install" };
		await ask("phone", "read", "GET", headers);
		expect(prisma.authSession.update).not.toHaveBeenCalled();
		expect(prisma.$transaction).not.toHaveBeenCalled();

		answer(newTokens());
		await vi.waitFor(() =>
			expect(tokenOf("phone").access_token).toMatch(/^access-new/),
		);
		await ask("phone", "read", "GET", headers);
		expect(prisma.$transaction).toHaveBeenCalledOnce();
	});

	it("never hands a session to a local read, also with a valid token", async () => {
		addSession("phone", 200_000);
		await expect(ask("phone")).resolves.toEqual({
			did: DID,
			session: undefined,
		});
		expect(sessions.isKnownSession("phone")).toBe(true);
		expect((await ask("phone", "pdsRead"))?.session).toBeDefined();
	});

	it("rejects an expired session row whatever its token says", async () => {
		addSession("phone", 200_000, { expiresAt: dbDateFromNow(-1) });
		await expect(ask("phone")).rejects.toThrow(UnauthorizedException);
	});

	it.each([
		["credential sessions", { kind: "credential" }],
		["unreadable session data", { sessionData: "{" }],
		["another account's tokens", { userDid: "did:plc:someoneelse" }],
	])("makes %s wait as before", (_, overrides) => {
		addSession("phone", 200_000, overrides);
		expect(sessions.admitLocalRead(rows.get("phone") as Row)).toBeUndefined();
	});

	it("treats a revoked viewer as anonymous on optional routes", async () => {
		addSession("phone", -60_000);
		pds.answer = invalidGrant;
		const optional = new OptionalAuthGuard(guard);
		const first = contextFor("phone");
		await expect(optional.canActivate(first.context)).resolves.toBe(true);
		expect(first.request.user?.did).toBe(DID);
		await vi.waitFor(() => expect(rows.has("phone")).toBe(false));

		const second = contextFor("phone");
		await expect(optional.canActivate(second.context)).resolves.toBe(true);
		expect(second.request.user).toBeUndefined();
	});

	it("shares its refresh with background work for the same account", async () => {
		addSession("phone", -60_000);
		const answer = holdPds();
		await ask("phone");
		const background = sessions.restore(DID);
		expect(await settled(background)).toBe(false);
		answer(newTokens());
		await expect(background).resolves.toMatchObject({ did: DID });
		expect(pds.usedTokens).toHaveLength(1);
	});

	it("replaces the token in the stored row before its old expiry matters", async () => {
		addSession("phone", 5_000);
		await ask("phone");
		await vi.waitFor(() =>
			expect(epochMs(tokenOf("phone").expires_at)).toBeGreaterThan(
				nowMs() + 60_000,
			),
		);
	});
});
