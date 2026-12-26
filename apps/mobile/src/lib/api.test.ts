import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSessionToken, saveSessionToken } from "./api";

const { client, forgetSavedUserMock, setSessionTokenMock } = vi.hoisted(() => {
	const client = { token: null as string | null };
	return {
		client,
		forgetSavedUserMock: vi.fn(),
		setSessionTokenMock: vi.fn((token: string | null) => {
			client.token = token;
		}),
	};
});

vi.mock("@opnshelf/api", () => ({
	configureApiClient: vi.fn(),
	setDeviceIdentity: vi.fn(),
	getSessionToken: () => client.token,
	setSessionToken: setSessionTokenMock,
}));

vi.mock("./device", () => ({ nativeDeviceIdentity: vi.fn() }));

vi.mock("expo-secure-store", () => ({
	getItemAsync: vi.fn(),
	setItemAsync: vi.fn(),
	deleteItemAsync: vi.fn(),
}));

vi.mock("./saved-user", () => ({ forgetSavedUser: forgetSavedUserMock }));

vi.mock("./env", () => ({ env: { apiUrl: "https://api.test.invalid" } }));

const testSession = "test-session";

beforeEach(() => {
	vi.clearAllMocks();
});

describe("loadSessionToken", () => {
	it("applies a present persisted session", async () => {
		vi.mocked(SecureStore.getItemAsync).mockResolvedValue(testSession);

		const result = await loadSessionToken();

		expect(result).toBe(testSession);
		expect(setSessionTokenMock).toHaveBeenCalledWith(result);
	});

	it("clears stale in-memory state when storage is empty", async () => {
		vi.mocked(SecureStore.getItemAsync).mockResolvedValue(null);

		await expect(loadSessionToken()).resolves.toBeNull();
		expect(setSessionTokenMock).toHaveBeenCalledWith(null);
	});

	it("clears in-memory state and rejects when storage cannot be read", async () => {
		const storageError = new Error("test read failure");
		vi.mocked(SecureStore.getItemAsync).mockRejectedValue(storageError);

		await expect(loadSessionToken()).rejects.toBe(storageError);
		expect(setSessionTokenMock).toHaveBeenCalledWith(null);
	});

	it.each([
		"resolves with the old session",
		"fails",
	])("keeps a session saved during a slow read that %s", async (outcome) => {
		let settle!: () => void;
		vi.mocked(SecureStore.getItemAsync).mockReturnValue(
			new Promise((resolve, reject) => {
				settle = () =>
					outcome === "fails"
						? reject(new Error("test read failure"))
						: resolve("old-session");
			}),
		);
		const read = loadSessionToken();
		await saveSessionToken(testSession);
		settle();

		// The caller gets the session that is in use, so the sign-in flow that
		// polls for a new session still finds it.
		await expect(read).resolves.toBe(testSession);
		expect(client.token).toBe(testSession);
	});
});

describe("saveSessionToken", () => {
	it.each([
		testSession,
		null,
	])("wipes the user saved for the previous session (%s)", async (token) => {
		await saveSessionToken(token);
		expect(forgetSavedUserMock).toHaveBeenCalledOnce();
	});

	it.each([
		testSession,
		null,
	])("does not wait for that wipe once the token is in use (%s)", async (token) => {
		forgetSavedUserMock.mockReturnValueOnce(new Promise(() => {}));
		const outcome = await Promise.race([
			saveSessionToken(token).then(() => "saved"),
			new Promise((resolve) => setTimeout(() => resolve("waiting"), 20)),
		]);
		expect(outcome).toBe("saved");
		expect(client.token).toBe(token);
	});

	it("persists a session before applying it in memory", async () => {
		vi.mocked(SecureStore.setItemAsync).mockResolvedValue(undefined);

		await saveSessionToken(testSession);

		expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
			"opnshelf_session_token",
			testSession,
		);
		expect(setSessionTokenMock).toHaveBeenCalledWith(testSession);
		expect(
			vi.mocked(SecureStore.setItemAsync).mock.invocationCallOrder[0],
		).toBeLessThan(setSessionTokenMock.mock.invocationCallOrder[0]);
	});

	it("rejects a failed write without changing in-memory state", async () => {
		const storageError = new Error("test write failure");
		vi.mocked(SecureStore.setItemAsync).mockRejectedValue(storageError);

		await expect(saveSessionToken(testSession)).rejects.toBe(storageError);
		expect(setSessionTokenMock).not.toHaveBeenCalled();
	});

	it("deletes a session before clearing it in memory", async () => {
		vi.mocked(SecureStore.deleteItemAsync).mockResolvedValue(undefined);

		await saveSessionToken(null);

		expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(
			"opnshelf_session_token",
		);
		expect(setSessionTokenMock).toHaveBeenCalledWith(null);
		expect(
			vi.mocked(SecureStore.deleteItemAsync).mock.invocationCallOrder[0],
		).toBeLessThan(setSessionTokenMock.mock.invocationCallOrder[0]);
	});

	it("rejects a failed delete without changing in-memory state", async () => {
		const storageError = new Error("test delete failure");
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValue(storageError);

		await expect(saveSessionToken(null)).rejects.toBe(storageError);
		expect(setSessionTokenMock).not.toHaveBeenCalled();
	});
});
