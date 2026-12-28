import type { UserDto } from "@opnshelf/api";
import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	forgetSavedUser,
	loadSavedUser,
	SAVED_USER_KEY,
	saveConfirmedUser,
} from "./saved-user";

const store = new Map<string, string>();

vi.mock("expo-secure-store", () => ({
	getItemAsync: vi.fn(),
	setItemAsync: vi.fn(),
	deleteItemAsync: vi.fn(),
}));

const token = "0f8fad5b-d9cb-469f-a165-70867728950e";
const user: UserDto = {
	did: "did:plc:reader",
	handle: "reader.test",
	displayName: "Reader",
	avatar: null,
	onboardingCompletedAt: "2026-01-01T00:00:00Z",
	needsOnboarding: false,
	emailVerifiedAt: "2026-01-01T00:00:00Z",
	needsEmailVerification: false,
	blueskyProfileUrl: "https://bsky.app/profile/reader.test",
	tangledProfileUrl: null,
	showBlueskyOnProfile: true,
	showTangledOnProfile: false,
	showAtmochiOnProfile: false,
};

beforeEach(async () => {
	vi.clearAllMocks();
	vi.mocked(SecureStore.getItemAsync).mockImplementation(
		async (key) => store.get(key) ?? null,
	);
	vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => {
		store.set(key, value);
	});
	vi.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
		store.delete(key);
	});
	await forgetSavedUser();
	vi.clearAllMocks();
});

describe("saved user", () => {
	it("restores the confirmed user for the same session only", async () => {
		await saveConfirmedUser(token, user);
		expect(await loadSavedUser(token)).toMatchObject({
			did: user.did,
			handle: user.handle,
			displayName: "Reader",
			avatar: null,
			needsOnboarding: false,
			needsEmailVerification: false,
		});
		expect(await loadSavedUser("another-session-id")).toBeNull();
	});

	it("stores neither the token nor anything the profile does not show", async () => {
		await saveConfirmedUser(token, user);
		const raw = store.get(SAVED_USER_KEY) ?? "";
		expect(raw).not.toContain(token);
		expect(Object.keys(JSON.parse(raw)).sort()).toEqual([
			"avatar",
			"did",
			"displayName",
			"handle",
			"session",
		]);
	});

	it.each([
		"",
		"not json",
		"null",
		"[]",
		"{}",
		'{"session":"7728950e","did":"did:plc:reader"}',
		'{"session":"7728950e","did":7,"handle":"reader.test","displayName":null,"avatar":null}',
		'{"session":"7728950e","did":"did:plc:reader","handle":"reader.test"}',
	])("ignores missing, older or corrupt data: %s", async (raw) => {
		store.set(SAVED_USER_KEY, raw);
		expect(await loadSavedUser(token)).toBeNull();
	});

	it("ignores storage that cannot be read", async () => {
		vi.mocked(SecureStore.getItemAsync).mockRejectedValue(new Error("locked"));
		expect(await loadSavedUser(token)).toBeNull();
	});

	it("starts without the user when the read hangs, and ignores a late answer", async () => {
		await saveConfirmedUser(token, user);
		const raw = store.get(SAVED_USER_KEY) ?? "";
		await forgetSavedUser();
		vi.useFakeTimers();
		try {
			let answer!: (raw: string) => void;
			vi.mocked(SecureStore.getItemAsync).mockReturnValue(
				new Promise((resolve) => {
					answer = resolve;
				}),
			);
			const loaded = vi.fn();
			void loadSavedUser(token).then(loaded);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(loaded.mock.calls).toEqual([[null]]);
			answer(raw);
			await vi.advanceTimersByTimeAsync(1);
		} finally {
			vi.useRealTimers();
		}
		// Taking the late answer for what is stored would skip this write.
		await saveConfirmedUser(token, user);
		expect(store.get(SAVED_USER_KEY)).toBe(raw);
	});

	it.each([
		{ needsOnboarding: true },
		{ needsEmailVerification: true },
	])("wipes the entry when the account is not settled: %o", async (state) => {
		await saveConfirmedUser(token, user);
		await saveConfirmedUser(token, { ...user, ...state });
		expect(store.has(SAVED_USER_KEY)).toBe(false);
	});

	it("writes only when something changed", async () => {
		await saveConfirmedUser(token, user);
		await loadSavedUser(token);
		await saveConfirmedUser(token, user);
		expect(SecureStore.setItemAsync).toHaveBeenCalledOnce();
	});

	it("lets a wipe win from a save that is still being written", async () => {
		const save = saveConfirmedUser(token, user);
		await forgetSavedUser();
		await save;
		expect(store.has(SAVED_USER_KEY)).toBe(false);
	});

	it("does not fail a sign-out when the wipe fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValue(new Error("io"));
		await expect(forgetSavedUser()).resolves.toBeUndefined();
	});
});
