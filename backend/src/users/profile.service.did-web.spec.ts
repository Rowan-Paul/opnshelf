import { BadGatewayException } from "@nestjs/common";
import { mockEnvironment } from "../../test/env";
import type { BackendEnv } from "../config/env.schema";
import type { PrismaService } from "../prisma/prisma.service";
import { ProfileService } from "./profile.service";

// profile.service.spec.ts replaces the DID resolver; this one keeps it.
describe("ProfileService for a did:web on a private host", () => {
	const did = "did:web:169.254.169.254";
	const fetch = vi.fn();
	const prisma = { user: { findUnique: vi.fn(), update: vi.fn() } };
	let service: ProfileService;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubGlobal("fetch", fetch);
		service = new ProfileService(
			prisma as unknown as PrismaService,
			mockEnvironment({ get: () => undefined }) as unknown as BackendEnv,
		);
	});
	afterEach(() => vi.unstubAllGlobals());

	it("answers 502 for the avatar without a request", async () => {
		prisma.user.findUnique.mockResolvedValue({
			profileAvatarCid: "bafyavatar",
			profileAvatarMimeType: "image/png",
		});
		await expect(
			service.streamAvatar(did, "bafyavatar", {} as never),
		).rejects.toBeInstanceOf(BadGatewayException);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("finds no social profiles without a request", async () => {
		await service.discoverSocialProfiles(did, "alice.example.com");
		expect(fetch).not.toHaveBeenCalled();
		expect(prisma.user.update).toHaveBeenCalledWith({
			where: { did },
			data: { blueskyProfileUrl: null, tangledProfileUrl: null },
		});
	});
});
