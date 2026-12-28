import {
	notificationsControllerRegisterDevice,
	notificationsControllerRemoveDevice,
} from "@opnshelf/api";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { type Href, router } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { posthog } from "./posthog";

const NOTIFICATION_SURFACES = [
	"movies",
	"shows",
	"discover",
	"notifications",
	"integrations",
	"trakt-sync",
];

const REGISTERED_TOKEN_KEY = "opnshelf_registered_push_token";
let activeUserDid: string | null = null;
let generation = 0;
let registrationEpoch = 0;
let tokenRegistration: {
	generation: number;
	promise: Promise<boolean>;
} | null = null;
const registrations = new Map<AbortController, Promise<void>>();
let registered = false;
const registrationListeners = new Set<() => void>();

export function isCurrentPushRegistered(): boolean {
	return registered;
}

export function subscribeToPushRegistration(listener: () => void): () => void {
	registrationListeners.add(listener);
	return () => registrationListeners.delete(listener);
}

function setRegistered(value: boolean): void {
	if (registered === value) return;
	registered = value;
	for (const listener of registrationListeners) listener();
}

/** A denied permission or failed delivery invalidates prior registration evidence. */
export function invalidatePushRegistration(): void {
	registrationEpoch++;
	tokenRegistration = null;
	setRegistered(false);
}

/** Invalidate token work started for a previous account. */
export function setPushUser(did: string | null): void {
	if (activeUserDid === did) return;
	activeUserDid = did;
	generation++;
	invalidatePushRegistration();
	for (const controller of registrations.keys()) controller.abort();
}

async function registerToken(
	token: string,
	expectedGeneration: number,
	expectedEpoch: number,
): Promise<void> {
	if (
		generation !== expectedGeneration ||
		registrationEpoch !== expectedEpoch ||
		!activeUserDid
	)
		return;
	// Keep the token independently of permission so sign-out can remove it later.
	await SecureStore.setItemAsync(REGISTERED_TOKEN_KEY, token);
	if (
		generation !== expectedGeneration ||
		registrationEpoch !== expectedEpoch ||
		!activeUserDid
	)
		return;
	const controller = new AbortController();
	const request = notificationsControllerRegisterDevice({
		body: { token, platform: Platform.OS === "ios" ? "ios" : "android" },
		signal: controller.signal,
		throwOnError: true,
	}).then(() => undefined);
	registrations.set(controller, request);
	try {
		await request;
	} finally {
		registrations.delete(controller);
	}
}

async function ensureAndroidChannel(): Promise<void> {
	if (Platform.OS !== "android") return;
	await Notifications.setNotificationChannelAsync("releases", {
		name: "Releases and watch stats",
		importance: Notifications.AndroidImportance.DEFAULT,
	});
}

Notifications.setNotificationHandler({
	handleNotification: async () => ({
		shouldShowBanner: true,
		shouldShowList: true,
		shouldPlaySound: true,
		shouldSetBadge: false,
	}),
});

function hasPermission(
	status: Notifications.NotificationPermissionsStatus,
): boolean {
	return (
		status.granted ||
		status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
	);
}

async function expoToken(
	devicePushToken?: Notifications.DevicePushToken,
): Promise<string | null> {
	if (!Device.isDevice || Platform.OS === "web") return null;
	await ensureAndroidChannel();
	const projectId =
		Constants.easConfig?.projectId ??
		Constants.expoConfig?.extra?.eas?.projectId;
	if (typeof projectId !== "string") return null;
	return (
		await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken })
	).data;
}

function registerAuthorizedToken(
	expectedGeneration: number,
	devicePushToken?: Notifications.DevicePushToken,
): Promise<boolean> {
	if (tokenRegistration?.generation === expectedGeneration)
		return tokenRegistration.promise;
	const expectedEpoch = registrationEpoch;
	const isCurrent = () =>
		generation === expectedGeneration && registrationEpoch === expectedEpoch;
	const promise = (async () => {
		try {
			const token = await expoToken(devicePushToken);
			if (!isCurrent()) return false;
			if (!token) {
				setRegistered(false);
				return false;
			}
			await registerToken(token, expectedGeneration, expectedEpoch);
			if (!isCurrent()) return false;
			setRegistered(true);
			return true;
		} catch (error) {
			if (isCurrent()) setRegistered(false);
			throw error;
		}
	})();
	tokenRegistration = { generation: expectedGeneration, promise };
	void promise
		.finally(() => {
			if (tokenRegistration?.promise === promise) tokenRegistration = null;
		})
		.catch(() => {});
	return promise;
}

export async function requestAndRegisterPush(
	onPermission?: (granted: boolean) => void,
): Promise<boolean> {
	if (!Device.isDevice || !activeUserDid) return false;
	const expectedGeneration = generation;
	await ensureAndroidChannel();
	const permission = await Notifications.requestPermissionsAsync();
	if (generation !== expectedGeneration) return false;
	const granted = hasPermission(permission);
	posthog?.capture("notification_permission_responded", { granted });
	onPermission?.(granted);
	if (!granted) {
		invalidatePushRegistration();
		return false;
	}
	return registerAuthorizedToken(expectedGeneration);
}

export async function syncAuthorizedPush(
	devicePushToken?: Notifications.DevicePushToken,
): Promise<void> {
	if (!Device.isDevice || !activeUserDid) return;
	const expectedGeneration = generation;
	const permission = await Notifications.getPermissionsAsync();
	if (generation !== expectedGeneration) return;
	if (!hasPermission(permission)) {
		invalidatePushRegistration();
		return;
	}
	await registerAuthorizedToken(expectedGeneration, devicePushToken);
}

/**
 * The backend removes a device by account, so when the same account signed back in
 * the removal can take its new registration too. One that is still on its way may
 * arrive before the removal, so it does not count either.
 */
function registerAgain(): void {
	if (!activeUserDid || (!registered && !tokenRegistration)) return;
	tokenRegistration = null;
	registerAuthorizedToken(generation).catch((error) =>
		console.warn("Could not register push again", error),
	);
}

/** Removes this install for the session that signs out, not a newer one. */
export async function removeCurrentPushDevice(
	sessionToken: string,
): Promise<void> {
	setPushUser(null);
	await Promise.race([
		Promise.allSettled([...registrations.values()]),
		new Promise<void>((resolve) => setTimeout(resolve, 500)),
	]);
	const token = await SecureStore.getItemAsync(REGISTERED_TOKEN_KEY);
	if (!token) return;
	try {
		await notificationsControllerRemoveDevice({
			body: { token },
			headers: { Authorization: `Bearer ${sessionToken}` },
			throwOnError: true,
		});
	} finally {
		registerAgain();
	}
	// An account that signed in meanwhile needs it for its own sign-out.
	if (!activeUserDid) await SecureStore.deleteItemAsync(REGISTERED_TOKEN_KEY);
}

export function openPushResponse(
	response: Notifications.NotificationResponse,
): void {
	const path = response.notification.request.content.data?.path;
	if (
		typeof path === "string" &&
		path.startsWith("/") &&
		!path.startsWith("//")
	) {
		const section = path.split("/")[1]?.split(/[?#]/)[0];
		posthog?.capture("notification_opened", {
			surface: NOTIFICATION_SURFACES.includes(section ?? "")
				? section
				: "other",
		});
		router.push(path as Href);
	}
}
