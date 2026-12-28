import { afterEach, expect, it, vi } from "vitest";
import { IntegrationError } from "../integrations/integration-error";
import { PopfeedSyncService } from "./popfeed-sync.service";

afterEach(() => vi.unstubAllGlobals());

function setup() {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const service = new PopfeedSyncService(
		{
			user: {
				findUniqueOrThrow: async () => ({
					timezone: "UTC",
					popfeedWriteEnabled: false,
				}),
			},
		} as never,
		{} as never,
		{} as never,
		{ NODE_ENV: "test" } as never,
		{} as never,
		{} as never,
		{} as never,
	);
	const locate = (userDid: string) =>
		service["credential"]({ userDid } as never);
	return { fetch, locate };
}

it("never requests a did:web document from a private host", async () => {
	const { fetch, locate } = setup();
	await expect(locate("did:web:169.254.169.254")).rejects.toBeInstanceOf(
		IntegrationError,
	);
	expect(fetch).not.toHaveBeenCalled();
});

it("asks for a DID document once while it is fresh", async () => {
	const { fetch, locate } = setup();
	const did = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
	fetch.mockResolvedValue(
		Response.json({
			id: did,
			alsoKnownAs: ["at://alice.example.com"],
			verificationMethod: [
				{
					id: `${did}#atproto`,
					type: "Multikey",
					controller: did,
					publicKeyMultibase:
						"zQ3shXjHeiBuRCKmM36cuYnm7YEMzhGnCmCyW92sRJ9pribSF",
				},
			],
			service: [
				{
					id: "#atproto_pds",
					type: "AtprotoPersonalDataServer",
					serviceEndpoint: "https://pds.example.com",
				},
			],
		}),
	);
	expect((await locate(did)).pds).toBe("https://pds.example.com");
	await locate(did);
	expect(fetch).toHaveBeenCalledOnce();
});
