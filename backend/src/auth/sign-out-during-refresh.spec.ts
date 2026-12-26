import { mockEnvironment } from "../../test/env";
import { dbDateFromNow, dbNow } from "../common/time";
import type { PrismaService } from "../prisma/prisma.service";
import { DeviceSessionsService } from "./device-sessions.service";
import { OAuthClientFactory } from "./oauth-client.factory";

vi.mock("../prisma/prisma.service", () => ({ PrismaService: vi.fn() }));

// The real OAuth and credential clients run here against a fake PDS: they
// decide when a refreshed session is stored and what happens when that fails.
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const PDS = "https://pds.test";
const SLOT = "phone";

interface Row {
	id: string;
	userDid: string;
	kind: string;
	sessionData: string;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
const jwt = (name: string) =>
	`e30.${Buffer.from(JSON.stringify({ exp: 4e9, name })).toString("base64url")}.x`;

describe("a sign-out while the PDS is refreshing the session", () => {
	const rows = new Map<string, Row>();
	const ended: string[] = [];
	let sessions: DeviceSessionsService;
	let dpopJwk: JsonWebKey;
	/** Lets the PDS answer the refresh that is waiting. */
	let answer: () => void;
	let refreshStarted: Promise<void>;

	const prisma = {
		authSession: {
			findUnique: async ({ where }: { where: { id: string } }) =>
				rows.get(where.id) ?? null,
			updateMany: async ({
				where,
				data,
			}: {
				where: { id: string };
				data: Partial<Row>;
			}) => {
				const row = rows.get(where.id);
				if (row) rows.set(where.id, { ...row, ...data });
				return { count: row ? 1 : 0 };
			},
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
				rows.set(where.id, row ? { ...row, ...update } : create);
			},
			deleteMany: async ({ where }: { where: { id: string } }) => ({
				count: rows.delete(where.id) ? 1 : 0,
			}),
		},
		$queryRaw: async ({ values }: { values: string[] }) => {
			const id = values[0] as string;
			return rows.delete(id) ? [{ id }] : [];
		},
	};

	const storedSession = (kind: string) => {
		const sessionData =
			kind === "oauth"
				? {
						dpopJwk,
						authMethod: { method: "none" },
						tokenSet: {
							iss: PDS,
							sub: DID,
							aud: `${PDS}/`,
							scope: "atproto",
							refresh_token: "refresh-old",
							access_token: "access-old",
							token_type: "DPoP",
							expires_at: dbDateFromNow(-60_000).toISOString(),
						},
					}
				: {
						did: DID,
						handle: "reader.test",
						accessJwt: jwt("access-old"),
						refreshJwt: jwt("refresh-old"),
						active: true,
						pdsUrl: PDS,
					};
		const row = {
			id: SLOT,
			userDid: DID,
			kind,
			sessionData: JSON.stringify(sessionData),
			expiresAt: dbDateFromNow(60_000),
			lastUsedAt: dbNow(),
		};
		rows.set(SLOT, row);
		return row;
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
		ended.length = 0;
		let started: () => void = () => {};
		refreshStarted = new Promise((resolve) => {
			started = resolve;
		});
		const answered = new Promise<void>((resolve) => {
			answer = resolve;
		});
		vi.stubGlobal(
			"fetch",
			async (input: string | URL | Request, init?: RequestInit) => {
				const request = new Request(input, init);
				const { pathname } = new URL(request.url);
				switch (pathname) {
					case "/.well-known/oauth-authorization-server":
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
					case "/.well-known/oauth-protected-resource":
						return json({ resource: PDS, authorization_servers: [PDS] });
					case "/oauth/token":
						started();
						await answered;
						return json({
							access_token: "access-new",
							refresh_token: "refresh-new",
							token_type: "DPoP",
							scope: "atproto",
							sub: DID,
							expires_in: 300,
						});
					case "/oauth/revoke":
						ended.push(
							new URLSearchParams(await request.text()).get("token") ?? "",
						);
						return json({});
					case "/xrpc/com.atproto.server.refreshSession":
						started();
						await answered;
						return json({
							did: DID,
							handle: "reader.test",
							accessJwt: jwt("access-new"),
							refreshJwt: jwt("refresh-new"),
							active: true,
						});
					case "/xrpc/com.atproto.server.getSession":
						return json({ did: DID, handle: "reader.test" });
					case "/xrpc/com.atproto.server.deleteSession":
						ended.push(
							request.headers.get("authorization") ===
								`Bearer ${jwt("refresh-new")}`
								? "refresh-new"
								: "another token",
						);
						return new Response(null, { status: 200 });
					case "/xrpc/com.atproto.identity.resolveHandle":
						return json({ did: DID });
				}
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
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each(["oauth", "credential"])(
		"stays signed out with this kind of session: %s",
		async (kind) => {
			const restore = sessions.restoreBySession(storedSession(kind));
			await refreshStarted;
			await sessions.revokeBySessionId(SLOT);
			answer();

			await expect(restore).resolves.toBeUndefined();
			expect(rows.has(SLOT)).toBe(false);
			// The PDS had already issued new tokens, so those end too.
			expect(ended).toEqual(["refresh-new"]);
			expect(sessions.isKnownSession(SLOT)).toBe(false);
		},
	);

	it("stays signed out when a request in progress refreshes its credential session", async () => {
		const row = storedSession("credential");
		answer();
		const session = (await sessions.restoreBySession(row)) as {
			refreshSession(): Promise<void>;
		};
		await sessions.revokeBySessionId(SLOT);

		await session.refreshSession();
		await vi.waitFor(() => expect(ended).toEqual(["refresh-new"]));
		expect(rows.has(SLOT)).toBe(false);
	});

	it("logs a failure to delete an ended credential session", async () => {
		const row = storedSession("credential");
		answer();
		const session = (await sessions.restoreBySession(row)) as {
			logout(): Promise<void>;
		};
		const { logger } = sessions as unknown as {
			logger: { warn: (message: string, error?: unknown) => void };
		};
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		const failure = new Error("database is down");
		vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(failure);

		await session.logout();
		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining("Failed to delete"),
				failure,
			),
		);
	});

	it.each(["oauth", "credential"])(
		"stores the refreshed %s session when nobody signed out",
		async (kind) => {
			answer();
			await expect(
				sessions.restoreBySession(storedSession(kind)),
			).resolves.toMatchObject({ did: DID });
			expect(rows.get(SLOT)?.sessionData).toContain(
				kind === "oauth" ? "refresh-new" : jwt("refresh-new"),
			);
			expect(ended).toEqual([]);
		},
	);
});
