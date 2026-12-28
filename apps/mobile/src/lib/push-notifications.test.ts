vi.mock("./posthog", () => ({ posthog: { capture: vi.fn() } }));

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	register: vi.fn(),
	remove: vi.fn(),
	getPermissions: vi.fn(),
	requestPermissions: vi.fn(),
	getToken: vi.fn(),
	setChannel: vi.fn(),
	getStored: vi.fn(),
	setStored: vi.fn(),
	deleteStored: vi.fn(),
}));

vi.mock("@opnshelf/api", () => ({
	notificationsControllerRegisterDevice: mocks.register,
	notificationsControllerRemoveDevice: mocks.remove,
}));
vi.mock("expo-constants", () => ({
	default: { easConfig: { projectId: "project" } },
}));
vi.mock("expo-device", () => ({ isDevice: true }));
vi.mock("expo-notifications", () => ({
	AndroidImportance: { DEFAULT: 3 },
	IosAuthorizationStatus: { PROVISIONAL: 3 },
	setNotificationHandler: vi.fn(),
	getPermissionsAsync: mocks.getPermissions,
	requestPermissionsAsync: mocks.requestPermissions,
	getExpoPushTokenAsync: mocks.getToken,
	setNotificationChannelAsync: mocks.setChannel,
}));
vi.mock("expo-secure-store", () => ({
	getItemAsync: mocks.getStored,
	setItemAsync: mocks.setStored,
	deleteItemAsync: mocks.deleteStored,
}));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

import { posthog } from "./posthog";
import {
	isCurrentPushRegistered,
	openPushResponse,
	removeCurrentPushDevice,
	requestAndRegisterPush,
	setPushUser,
	subscribeToPushRegistration,
	syncAuthorizedPush,
} from "./push-notifications";

it.each([
	["/discover/collections/private-id", "discover"],
	["/movies/42/-", "movies"],
	["/private-section", "other"],
])("reports where %s opened without its path", (path, surface) => {
	openPushResponse({
		notification: { request: { content: { data: { path } } } },
	} as never);
	expect(posthog?.capture).toHaveBeenLastCalledWith("notification_opened", {
		surface,
	});
});

describe("push registration", () => {
	beforeEach(() => {
		setPushUser(null);
		vi.clearAllMocks();
		mocks.register.mockResolvedValue({});
		mocks.remove.mockResolvedValue({});
		mocks.setChannel.mockResolvedValue(undefined);
		mocks.setStored.mockResolvedValue(undefined);
		mocks.deleteStored.mockResolvedValue(undefined);
		mocks.getStored.mockResolvedValue("ExpoPushToken[known]");
		mocks.getPermissions.mockResolvedValue({ granted: true });
		mocks.requestPermissions.mockResolvedValue({ granted: true });
		mocks.getToken.mockResolvedValue({ data: "ExpoPushToken[known]" });
	});

	it("reports permission before a failed Android token fetch", async () => {
		setPushUser("did:plc:alice");
		mocks.getToken.mockRejectedValue(new Error("INTERNAL_SERVER_ERROR"));
		const permissionChanged = vi.fn();
		await expect(requestAndRegisterPush(permissionChanged)).rejects.toThrow();
		expect(permissionChanged).toHaveBeenCalledWith(true);
		expect(mocks.register).not.toHaveBeenCalled();
		expect(isCurrentPushRegistered()).toBe(false);
	});

	it("reports current registration only after successful backend registration, and clears on account change", async () => {
		setPushUser("did:plc:alice");
		const listener = vi.fn();
		const unsubscribe = subscribeToPushRegistration(listener);
		expect(isCurrentPushRegistered()).toBe(false);
		await syncAuthorizedPush();
		expect(isCurrentPushRegistered()).toBe(true);
		expect(listener).toHaveBeenCalledOnce();
		setPushUser("did:plc:bob");
		expect(isCurrentPushRegistered()).toBe(false);
		expect(listener).toHaveBeenCalledTimes(2);
		unsubscribe();
	});

	it("clears current registration when the backend rejects token refresh", async () => {
		setPushUser("did:plc:alice");
		await syncAuthorizedPush();
		expect(isCurrentPushRegistered()).toBe(true);
		mocks.register.mockRejectedValueOnce(new Error("network error"));
		await expect(syncAuthorizedPush()).rejects.toThrow("network error");
		expect(isCurrentPushRegistered()).toBe(false);
	});

	it("shares concurrent token fetches from enabling and the token listener", async () => {
		setPushUser("did:plc:alice");
		let finishToken!: (value: { data: string }) => void;
		mocks.getToken.mockReturnValue(
			new Promise((resolve) => {
				finishToken = resolve;
			}),
		);
		const enabling = requestAndRegisterPush();
		await vi.waitFor(() => expect(mocks.getToken).toHaveBeenCalled());
		const syncing = syncAuthorizedPush();
		await new Promise((resolve) => setTimeout(resolve, 0));
		finishToken({ data: "ExpoPushToken[known]" });
		await Promise.all([enabling, syncing]);
		expect(mocks.getToken).toHaveBeenCalledOnce();
		expect(mocks.register).toHaveBeenCalledOnce();
	});

	it.each([
		"sync",
		"request",
	])("does not resurrect registration after %s observes permission denial", async (source) => {
		setPushUser("did:plc:alice");
		let finishRegistration!: () => void;
		mocks.register.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finishRegistration = resolve;
				}),
		);
		const pending = requestAndRegisterPush();
		await vi.waitFor(() => expect(mocks.register).toHaveBeenCalledOnce());
		mocks.getPermissions.mockResolvedValue({ granted: false });
		mocks.requestPermissions.mockResolvedValue({ granted: false });
		if (source === "sync") await syncAuthorizedPush();
		else expect(await requestAndRegisterPush()).toBe(false);
		expect(isCurrentPushRegistered()).toBe(false);
		mocks.requestPermissions.mockResolvedValue({ granted: true });
		expect(await requestAndRegisterPush()).toBe(true);
		expect(mocks.register).toHaveBeenCalledTimes(2);
		finishRegistration();
		expect(await pending).toBe(false);
		expect(isCurrentPushRegistered()).toBe(true);
	});

	it("uses a rotated native token without asking the native service for it again", async () => {
		setPushUser("did:plc:alice");
		const devicePushToken = { type: "android", data: "rotated" } as const;
		await syncAuthorizedPush(devicePushToken);
		expect(mocks.getToken).toHaveBeenCalledWith({
			projectId: "project",
			devicePushToken,
		});
	});

	it("creates the Android channel before asking for permission", async () => {
		setPushUser("did:plc:alice");
		expect(await requestAndRegisterPush()).toBe(true);
		expect(mocks.setChannel.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.requestPermissions.mock.invocationCallOrder[0],
		);
		expect(mocks.register).toHaveBeenCalledOnce();
	});

	it("removes a registered token after permission is revoked", async () => {
		setPushUser("did:plc:alice");
		mocks.getPermissions.mockResolvedValue({ granted: false });
		await removeCurrentPushDevice("session-a");
		expect(mocks.remove).toHaveBeenCalledWith(
			expect.objectContaining({ body: { token: "ExpoPushToken[known]" } }),
		);
		expect(mocks.getToken).not.toHaveBeenCalled();
	});

	it("does not register when sign-out overtakes token retrieval", async () => {
		setPushUser("did:plc:alice");
		let finishToken: (value: { data: string }) => void = () => {};
		mocks.getToken.mockReturnValue(
			new Promise((resolve) => {
				finishToken = resolve;
			}),
		);
		const syncing = syncAuthorizedPush();
		await vi.waitFor(() => expect(mocks.getToken).toHaveBeenCalled());
		await removeCurrentPushDevice("session-a");
		finishToken({ data: "ExpoPushToken[late]" });
		await syncing;
		expect(mocks.register).not.toHaveBeenCalled();
	});

	it("aborts a registration in flight before removing the device", async () => {
		setPushUser("did:plc:alice");
		mocks.register.mockImplementation(
			({ signal }: { signal: AbortSignal }) =>
				new Promise((_, reject) => {
					signal.addEventListener("abort", () => reject(new Error("aborted")));
				}),
		);
		const syncing = syncAuthorizedPush();
		await vi.waitFor(() => expect(mocks.register).toHaveBeenCalled());
		const removing = removeCurrentPushDevice("session-a");
		await expect(syncing).rejects.toThrow("aborted");
		await removing;
		expect(mocks.remove).toHaveBeenCalledWith(
			expect.objectContaining({ body: { token: "ExpoPushToken[known]" } }),
		);
	});

	it("leaves an account that signed in during the clean-up registered", async () => {
		setPushUser("did:plc:alice");
		mocks.remove.mockImplementation(async () => {
			setPushUser("did:plc:bob");
			return {};
		});
		await removeCurrentPushDevice("session-a");
		expect(mocks.remove).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: { Authorization: "Bearer session-a" },
			}),
		);
		expect(mocks.deleteStored).not.toHaveBeenCalled();
	});

	describe("when the same account signs back in during the clean-up", () => {
		/** The new registration has finished, or is still on its way. */
		const signBackIn = async (finished: boolean) => {
			let finishRemoval!: () => void;
			mocks.remove.mockReturnValue(
				new Promise((resolve) => {
					finishRemoval = () => resolve({});
				}),
			);
			setPushUser("did:plc:alice");
			const removing = removeCurrentPushDevice("session-a");
			await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalled());
			setPushUser("did:plc:alice");
			if (!finished) mocks.register.mockReturnValueOnce(new Promise(() => {}));
			const syncing = syncAuthorizedPush();
			if (finished) await syncing;
			await vi.waitFor(() => expect(mocks.register).toHaveBeenCalledOnce());
			return { removing, finishRemoval };
		};

		it.each([
			true,
			false,
		])("registers again after the removal (first one finished: %s)", async (finished) => {
			const { removing, finishRemoval } = await signBackIn(finished);
			finishRemoval();
			await removing;
			await vi.waitFor(() => expect(mocks.register).toHaveBeenCalledTimes(2));
			await vi.waitFor(() => expect(isCurrentPushRegistered()).toBe(true));
		});

		it("does not fail the sign-out when that registration fails", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const { removing, finishRemoval } = await signBackIn(true);
			mocks.register.mockRejectedValueOnce(new Error("offline"));
			finishRemoval();
			await expect(removing).resolves.toBeUndefined();
			await vi.waitFor(() => expect(isCurrentPushRegistered()).toBe(false));
			warn.mockRestore();
		});
	});
});
