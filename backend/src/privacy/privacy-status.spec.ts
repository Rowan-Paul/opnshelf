import { spacesAvailability } from "./privacy-status";

function sessionReturning(response: Response) {
	return {
		did: "did:plc:owner",
		fetchHandler: vi.fn().mockResolvedValue(response),
		getTokenInfo: vi.fn(),
	};
}

it("detects Spaces when the PDS accepts the probe", async () => {
	const session = sessionReturning(Response.json({ spaces: [] }));
	await expect(spacesAvailability(session)).resolves.toBe("available");
	expect(session.fetchHandler).toHaveBeenCalledWith(
		"/xrpc/com.atproto.space.listSpaces?limit=1",
		{ signal: expect.any(AbortSignal) },
	);
});

it.each(["InsufficientScope", "ScopeMissingError"])(
	"detects Spaces when the endpoint denies the probe with %s",
	async (error) => {
		const session = sessionReturning(Response.json({ error }, { status: 403 }));
		await expect(spacesAvailability(session)).resolves.toBe("available");
	},
);

it.each([
	[501, "MethodNotImplemented", "unsupported"],
	[403, "Forbidden", "unavailable"],
	[503, "ScopeMissingError", "unavailable"],
] as const)("classifies %s %s as %s", async (status, error, availability) => {
	const session = sessionReturning(Response.json({ error }, { status }));
	await expect(spacesAvailability(session)).resolves.toBe(availability);
});
