import { userByHandleOrDid } from "./user-identifier";

describe("userByHandleOrDid", () => {
	it("looks a DID up by DID, unchanged", () => {
		expect(userByHandleOrDid("did:plc:abc123")).toEqual({
			did: "did:plc:abc123",
		});
		expect(userByHandleOrDid("did:web:Example.com")).toEqual({
			did: "did:web:Example.com",
		});
	});

	it("normalizes anything else as a handle", () => {
		expect(userByHandleOrDid(" @Alice.Example ")).toEqual({
			handle: "alice.example",
		});
	});
});
