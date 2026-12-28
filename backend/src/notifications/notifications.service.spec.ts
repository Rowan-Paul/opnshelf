import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureProductEvent } from "../analytics/capture";
import { NotificationsService } from "./notifications.service";

vi.mock("../analytics/capture", () => ({
	captureProductEvent: vi.fn(),
	isProductAnalyticsEnabled: () => true,
}));

describe("NotificationsService", () => {
	const settings = {
		userDid: "did:plc:user",
		email: null,
		pendingEmail: null,
		emailVerifiedAt: null,
		emailCodeHash: null,
		emailCodeExpiresAt: null,
		emailCodeAttempts: 0,
		emailIsCustom: false,
		pushInitialized: false,
		pushNewReleases: false,
		pushWatchlistReleases: false,
		pushNewSeasons: false,
		pushStats: false,
		pushSyncErrors: false,
		emailNewReleases: true,
		emailWatchlistReleases: true,
		emailNewSeasons: true,
		emailStats: true,
	};
	const prisma = {
		notificationCollection: { findFirst: vi.fn() },
		notificationSettings: {
			findUnique: vi.fn(),
			upsert: vi.fn(),
			update: vi.fn(),
		},
		pushDevice: {
			count: vi.fn(),
			findMany: vi.fn(),
			findUnique: vi.fn(),
			upsert: vi.fn(),
			deleteMany: vi.fn(),
		},
	};
	const email = { sendNotification: vi.fn() };
	const service = new NotificationsService(
		prisma as never,
		email as never,
		{ FRONTEND_URL: "https://staging.opnshelf.xyz" } as never,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		prisma.notificationSettings.findUnique.mockResolvedValue(settings);
		prisma.notificationSettings.upsert.mockResolvedValue(settings);
		prisma.pushDevice.count.mockResolvedValue(0);
		prisma.pushDevice.findUnique.mockResolvedValue(null);
		email.sendNotification.mockResolvedValue(undefined);
	});

	afterEach(() => vi.unstubAllGlobals());
	it("reports rejected push delivery and removes expired device registrations", async () => {
		prisma.pushDevice.findMany.mockResolvedValue([
			{ token: "ExpoPushToken[test]" },
		]);
		const fetch = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				data: { status: "error", details: { error: "DeviceNotRegistered" } },
			}),
		});
		vi.stubGlobal("fetch", fetch);
		await expect(service.sendTest("did:plc:user", "push")).rejects.toThrow(
			"One or more devices",
		);
		expect(prisma.pushDevice.deleteMany).toHaveBeenCalledWith({
			where: { token: "ExpoPushToken[test]" },
		});
		const payload = JSON.parse(fetch.mock.calls[0][1].body);
		expect(payload).toMatchObject({
			channelId: "releases",
			data: { path: "/settings/notifications" },
		});
	});

	it("sends test email only to the authenticated user's verified address", async () => {
		await expect(service.sendTest("did:plc:user", "email")).rejects.toThrow(
			"Confirm",
		);
		expect(email.sendNotification).not.toHaveBeenCalled();
		prisma.notificationSettings.upsert.mockResolvedValue({
			...settings,
			email: "verified@example.com",
			emailVerifiedAt: new Date(),
		});
		await service.sendTest("did:plc:user", "email");
		expect(email.sendNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				to: "verified@example.com",
				html: expect.stringContaining(
					"https://staging.opnshelf.xyz/logo192.png",
				),
			}),
		);
	});

	it("does not claim a test push was sent without a registered device", async () => {
		prisma.pushDevice.findMany.mockResolvedValue([]);
		await expect(service.sendTest("did:plc:user", "push")).rejects.toThrow(
			"Enable mobile",
		);
		expect(prisma.pushDevice.findMany).toHaveBeenCalledWith({
			where: { userDid: "did:plc:user" },
		});
	});

	it("does not replace a verified address until the new code is confirmed", async () => {
		const existing = {
			...settings,
			email: "old@example.com",
			emailVerifiedAt: new Date(),
		};
		prisma.notificationSettings.upsert.mockResolvedValueOnce(existing);
		await service.requestEmail("did:plc:user", " New@Example.com ");
		expect(email.sendNotification).toHaveBeenCalledWith(
			expect.objectContaining({ to: "new@example.com" }),
		);
		// Both formats must carry the code that was stored, in one piece.
		const sent = email.sendNotification.mock.calls[0][0];
		const code = /code is (\d{6})\./.exec(sent.text)?.[1];
		expect(sent.html).toContain(`>${code}</td>`);
		expect(sent.html).toContain("https://staging.opnshelf.xyz/logo192.png");
		expect(
			prisma.notificationSettings.upsert.mock.calls[0][0].update.emailCodeHash,
		).toBe(createHash("sha256").update(String(code)).digest("hex"));
		expect(prisma.notificationSettings.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				update: expect.objectContaining({ pendingEmail: "new@example.com" }),
			}),
		);
		expect(
			prisma.notificationSettings.upsert.mock.calls[0][0].update.email,
		).toBeUndefined();
	});

	it("limits incorrect confirmation attempts", async () => {
		prisma.notificationSettings.upsert.mockResolvedValue({
			...settings,
			pendingEmail: "new@example.com",
			emailCodeHash: "0".repeat(64),
			emailCodeExpiresAt: new Date(Date.now() + 60_000),
			emailCodeAttempts: 5,
		});
		await expect(
			service.confirmEmail("did:plc:user", "123456"),
		).rejects.toBeInstanceOf(BadRequestException);
		expect(prisma.notificationSettings.update).not.toHaveBeenCalled();
	});

	it("returns and saves the sync push preference independently of media categories", async () => {
		expect(await service.getSettings(settings.userDid)).toMatchObject({
			pushSyncErrors: false,
		});
		await service.updateSettings(settings.userDid, { pushSyncErrors: true });
		expect(prisma.notificationSettings.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { userDid: settings.userDid },
				update: { pushSyncErrors: true, nextQueueAt: expect.any(Date) },
			}),
		);
	});

	it("reports only the preferences that changed", async () => {
		await service.updateSettings(settings.userDid, {
			pushStats: true,
			emailStats: true,
			emailNewSeasons: false,
		});
		expect(
			vi.mocked(captureProductEvent).mock.calls.map((call) => call.slice(1)),
		).toEqual([
			[
				settings.userDid,
				"notification_preference_changed",
				{ setting: "pushStats", enabled: true, via: "settings" },
			],
			[
				settings.userDid,
				"notification_preference_changed",
				{ setting: "emailNewSeasons", enabled: false, via: "settings" },
			],
		]);
	});

	it("saves preferences when the earlier ones cannot be read for analytics", async () => {
		prisma.notificationSettings.findUnique.mockRejectedValue(new Error("down"));
		await service.updateSettings(settings.userDid, {
			pushStats: true,
			emailStats: true,
		});
		expect(prisma.notificationSettings.upsert).toHaveBeenCalled();
		expect(captureProductEvent).toHaveBeenCalledOnce();
	});

	it("lets push choices made before registration replace the defaults", async () => {
		const push = {
			pushNewReleases: false,
			pushWatchlistReleases: true,
			pushNewSeasons: false,
			pushStats: false,
		};
		const saved = () =>
			prisma.notificationSettings.upsert.mock.calls[0][0].update;
		await service.updateSettings(settings.userDid, push);
		expect(saved()).toMatchObject({ ...push, pushInitialized: true });

		// Turning everything off, or one switch, must not cancel the later opt-in.
		for (const patch of [
			{ ...push, pushWatchlistReleases: false },
			{ pushStats: true },
		]) {
			prisma.notificationSettings.upsert.mockClear();
			await service.updateSettings(settings.userDid, patch);
			expect(saved()).not.toHaveProperty("pushInitialized");
		}
	});

	it("enables push defaults only on the first device registration", async () => {
		prisma.pushDevice.upsert.mockResolvedValue({});
		await service.registerPushDevice("did:plc:user", {
			token: "ExpoPushToken[test]",
			platform: "ios",
		});
		expect(prisma.notificationSettings.update).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					pushInitialized: true,
					pushStats: true,
				}),
			}),
		);
		expect(
			prisma.notificationSettings.update.mock.calls[0][0].data.pushSyncErrors,
		).toBeUndefined();
		prisma.notificationSettings.update.mockClear();
		prisma.notificationSettings.upsert.mockResolvedValue({
			...settings,
			pushInitialized: true,
		});
		prisma.pushDevice.findUnique.mockResolvedValue({ userDid: "did:plc:user" });
		await service.registerPushDevice("did:plc:user", {
			token: "ExpoPushToken[test]",
			platform: "ios",
		});
		expect(prisma.notificationSettings.update).not.toHaveBeenCalled();
	});

	it("makes a new device due without resetting existing push preferences", async () => {
		prisma.notificationSettings.upsert.mockResolvedValue({
			...settings,
			pushInitialized: true,
		});
		await service.registerPushDevice("did:plc:user", {
			token: "ExpoPushToken[new]",
			platform: "android",
		});
		expect(prisma.notificationSettings.update).toHaveBeenCalledWith({
			where: { userDid: "did:plc:user" },
			data: { nextQueueAt: expect.any(Date) },
		});
	});
	it("does not expose another recipient's collection or delivery metadata", async () => {
		prisma.notificationCollection.findFirst.mockResolvedValue(null);
		await expect(
			service.getCollection("did:plc:user", "other-users-id"),
		).rejects.toThrow("unavailable");
		expect(prisma.notificationCollection.findFirst).toHaveBeenCalledWith({
			where: { id: "other-users-id", userDid: "did:plc:user" },
		});
		prisma.notificationCollection.findFirst.mockResolvedValue({
			id: "own",
			heading: "Releases",
			recap: null,
			periodStart: "2026-09-21",
			periodEnd: "2026-09-27",
			items: [],
			userDid: "did:plc:user",
			body: "private delivery copy",
		});
		expect(await service.getCollection("did:plc:user", "own")).toEqual({
			id: "own",
			heading: "Releases",
			recap: null,
			periodStart: "2026-09-21",
			periodEnd: "2026-09-27",
			items: [],
		});
	});
});
