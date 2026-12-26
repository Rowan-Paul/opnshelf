import { createSafeDidResolver } from "./safe-did-resolver";
import { createSafeFetch } from "./safe-fetch";

const PLC = "https://plc.example.com";

/** The real URL guards, with the transport swapped out. */
function setup() {
	const transport = vi.fn();
	const resolver = createSafeDidResolver(PLC, {
		fetch: createSafeFetch({ fetch: transport as never }),
	});
	return { transport, resolver };
}

const document = (did: string) => ({
	id: did,
	alsoKnownAs: ["at://alice.example.com"],
	verificationMethod: [
		{
			id: `${did}#atproto`,
			type: "Multikey",
			controller: did,
			publicKeyMultibase: "zQ3shXjHeiBuRCKmM36cuYnm7YEMzhGnCmCyW92sRJ9pribSF",
		},
	],
	service: [
		{
			id: "#atproto_pds",
			type: "AtprotoPersonalDataServer",
			serviceEndpoint: "https://pds.example.com",
		},
	],
});

describe("createSafeDidResolver", () => {
	it("resolves a public did:web", async () => {
		const { transport, resolver } = setup();
		const did = "did:web:alice.example.com";
		transport.mockResolvedValue(Response.json(document(did)));

		expect((await resolver.resolveAtprotoData(did)).pds).toBe(
			"https://pds.example.com",
		);
		expect(transport.mock.calls[0]?.[0]).toBe(
			"https://alice.example.com/.well-known/did.json",
		);
	});

	it.each([
		"did:web:127.0.0.1",
		"did:web:169.254.169.254",
		"did:web:localhost",
		"did:web:localhost%3A3001",
		"did:web:example.com%3A8443",
		"did:web:example.com%2Fadmin%3F",
		"did:web:example.com:path",
	])("never requests %s", async (did) => {
		const { transport, resolver } = setup();
		await expect(resolver.resolveAtprotoData(did)).rejects.toThrow();
		expect(transport).not.toHaveBeenCalled();
	});

	it("hands the transport a lookup that refuses private addresses", async () => {
		// Real undici: the lookup fails before any socket opens.
		const lookup = vi.fn((_host, _options, callback) =>
			callback(null, [{ address: "10.0.0.1", family: 4 }]),
		);
		const resolver = createSafeDidResolver(PLC, {
			fetch: createSafeFetch({ lookup }),
		});
		await expect(
			resolver.resolveAtprotoData("did:web:rebind.example.com"),
		).rejects.toMatchObject({ cause: { name: "BlockedAddressError" } });
		expect(lookup).toHaveBeenCalled();
	});

	it("does not follow a redirect", async () => {
		const { transport, resolver } = setup();
		transport.mockResolvedValue(
			new Response(null, {
				status: 302,
				headers: { location: "https://other.example.com" },
			}),
		);
		await expect(
			resolver.resolveAtprotoData("did:web:alice.example.com"),
		).rejects.toThrow("redirect");
		expect(transport).toHaveBeenCalledOnce();
	});

	it("refuses an oversized document", async () => {
		const { transport, resolver } = setup();
		transport.mockResolvedValue(new Response("x".repeat(64 * 1024 + 1)));
		await expect(
			resolver.resolveAtprotoData("did:web:alice.example.com"),
		).rejects.toThrow("too large");
	});
});
