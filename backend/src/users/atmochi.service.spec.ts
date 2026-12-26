import { BadGatewayException } from "@nestjs/common";
import { mockEnvironment } from "../../test/env";

const mockResolveAtprotoData = vi.fn();
vi.mock("../common/safe-did-resolver", () => ({
	createSafeDidResolver: () => ({ resolveAtprotoData: mockResolveAtprotoData }),
}));

// The real safeFetch with only the transport swapped, as in profile.service.spec.
const mockUpstreamFetch = vi.fn();
vi.mock("../common/safe-fetch", async () => {
	const actual = await vi.importActual<typeof import("../common/safe-fetch")>(
		"../common/safe-fetch",
	);
	return {
		...actual,
		safeFetch: actual.createSafeFetch({
			fetch: (...args) => mockUpstreamFetch(...args),
		}),
	};
});

let clock = 0;
vi.mock("../common/time", async () => ({
	...(await vi.importActual<typeof import("../common/time")>("../common/time")),
	nowMs: () => clock,
}));

import { AtmochiService } from "./atmochi.service";

const DID = "did:plc:123";

function png(width = 72, height = 96, size = 64): Buffer {
	const bytes = Buffer.alloc(size);
	Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
	bytes.writeUInt32BE(width, 16);
	bytes.writeUInt32BE(height, 20);
	return bytes;
}

const pet = (overrides: object = {}) => ({
	name: "Mochi",
	spriteSheet: { spriteSheet: { ref: { $link: "bafysprite" } } },
	...overrides,
});

/** Answers the record request, then the blob request. */
function pds(
	record: () => Response,
	blob = () => new Response(png() as never),
) {
	mockUpstreamFetch.mockImplementation(async (url: string) =>
		url.includes("getBlob") ? blob() : record(),
	);
}
const found = (value: unknown) => () => Response.json({ value });

describe("AtmochiService", () => {
	let service: AtmochiService;

	beforeEach(() => {
		clock = 0;
		mockUpstreamFetch.mockReset();
		mockResolveAtprotoData
			.mockReset()
			.mockResolvedValue({ pds: "https://pds.example.com" });
		service = new AtmochiService(
			mockEnvironment({ NODE_ENV: "production" } as never),
		);
	});

	it("reads the pet and inlines its sprite sheet", async () => {
		pds(found(pet()));

		expect(await service.getPet(DID)).toEqual({
			name: "Mochi",
			spriteSheet: `data:image/png;base64,${png().toString("base64")}`,
		});
		expect(mockUpstreamFetch.mock.calls.map(([url]) => url)).toEqual([
			`https://pds.example.com/xrpc/com.atproto.repo.getRecord?repo=did%3Aplc%3A123&collection=dev.arigonzalez.atmochi.pet&rkey=self`,
			`https://pds.example.com/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3A123&cid=bafysprite`,
		]);
	});

	it.each([400, 404])("has no pet when the PDS says %i", async (status) => {
		pds(() => new Response(null, { status }));
		expect(await service.getPet(DID)).toBeNull();
	});

	it.each([[null], ["text"], [{}], [{ name: 4 }], [{ name: "  " }]])(
		"ignores a record without a usable name: %j",
		async (value) => {
			pds(found(value));
			expect(await service.getPet(DID)).toBeNull();
		},
	);

	it("cuts a name that is longer than Atmochi allows", async () => {
		// One visible character, seven code points.
		pds(found({ name: "👨‍👩‍👧‍👦".repeat(40) }));
		expect((await service.getPet(DID))?.name).toBe("👨‍👩‍👧‍👦".repeat(32));
	});

	it.each([
		["no sheet", pet({ spriteSheet: undefined }), png()],
		["another size", pet(), png(4096, 4096)],
		["another type", pet(), Buffer.from("<svg>".repeat(20))],
		["too many bytes", pet(), png(72, 96, 64 * 1024 + 1)],
	])("keeps the pet without a picture: %s", async (_, record, blob) => {
		pds(found(record), () => new Response(blob as never));
		expect(await service.getPet(DID)).toEqual({
			name: "Mochi",
			spriteSheet: null,
		});
	});

	it("keeps the pet when the picture fails to load", async () => {
		pds(found(pet()), () => new Response(null, { status: 500 }));
		expect((await service.getPet(DID))?.spriteSheet).toBeNull();
	});

	it("refuses a PDS on a private host", async () => {
		mockResolveAtprotoData.mockResolvedValue({ pds: "https://127.0.0.1" });
		await expect(service.getPet(DID)).rejects.toThrow(BadGatewayException);
		expect(mockUpstreamFetch).not.toHaveBeenCalled();
	});

	it("asks the PDS once for simultaneous and repeated reads", async () => {
		pds(found(pet()));
		await Promise.all([service.getPet(DID), service.getPet(DID)]);
		await service.getPet(DID);
		expect(mockUpstreamFetch).toHaveBeenCalledTimes(2);
	});

	it("keeps a pet for ten minutes, and a miss or failure for one", async () => {
		pds(found(pet()));
		await service.getPet(DID);
		clock = 9 * 60_000;
		pds(() => new Response(null, { status: 500 }));
		expect((await service.getPet(DID))?.name).toBe("Mochi");

		clock = 10 * 60_000;
		await expect(service.getPet(DID)).rejects.toThrow(BadGatewayException);
		pds(() => new Response(null, { status: 404 }));
		await expect(service.getPet(DID)).rejects.toThrow(BadGatewayException);

		clock = 11 * 60_000;
		expect(await service.getPet(DID)).toBeNull();
		pds(found(pet()));
		expect(await service.getPet(DID)).toBeNull();

		clock = 12 * 60_000;
		expect((await service.getPet(DID))?.name).toBe("Mochi");
	});
});
