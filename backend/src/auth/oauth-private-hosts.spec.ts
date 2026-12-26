import { mockEnvironment } from "../../test/env";
import type { BackendEnv } from "../config/env.schema";
import type { PrismaService } from "../prisma/prisma.service";
import { OAuthClientFactory } from "./oauth-client.factory";

const DID = "did:web:alice.example.com";

/** The real OAuth client and URL guard; only what leaves this process is fake. */
function login(backendUrl: string, handle: string, pds?: string) {
	const real = globalThis.fetch;
	const requested: string[] = [];
	const refused: string[] = [];
	vi.stubGlobal("fetch", async (input: Request | string, init?: object) => {
		const { href, hostname } = new URL(
			input instanceof Request ? input.url : input,
		);
		if (hostname === "alice.example.com") {
			return Response.json({
				"@context": ["https://www.w3.org/ns/did/v1"],
				id: DID,
				service: [
					{
						id: "#atproto_pds",
						type: "AtprotoPersonalDataServer",
						serviceEndpoint: pds,
					},
				],
			});
		}
		// Without a guard the request would go out, so record it and stop there.
		if (!init || !("dispatcher" in init)) {
			requested.push(href);
			throw new TypeError("fetch failed");
		}
		// With one, Node's own fetch must refuse before any socket opens.
		return real(input, init as RequestInit).catch((error: Error) => {
			refused.push((error.cause as Error).name);
			throw error;
		});
	});
	const env = mockEnvironment({
		BACKEND_PUBLIC_URL: backendUrl,
		PORT: 3001,
		NODE_ENV: "test",
	}) as unknown as BackendEnv;
	const factory = new OAuthClientFactory({} as PrismaService, env);
	factory.onModuleInit();
	return factory
		.getBaseClient()
		.authorize(handle)
		.then(
			() => ({ failed: false, requested, refused }),
			() => ({ failed: true, requested, refused }),
		);
}

describe("OAuth sign-in on private hosts", () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each([
		["a did:web", "did:web:169.254.169.254", undefined],
		["a server URL", "https://10.0.0.7", undefined],
		["an internal server URL", "https://backend.railway.internal", undefined],
		["the PDS in a public DID document", DID, "https://10.0.0.5"],
	])("refuses %s", async (_name, handle, pds) => {
		const result = await login("https://api.example.com", handle, pds);
		expect(result.failed).toBe(true);
		expect(result.requested).toEqual([]);
		expect(result.refused).toContain("BlockedUrlError");
	});

	it("still reaches a local PDS from a local backend", async () => {
		const result = await login(
			"http://127.0.0.1:3001",
			"http://localhost:2583",
		);
		expect(result.requested[0]).toMatch(/^http:\/\/localhost:2583\//);
	});
});
