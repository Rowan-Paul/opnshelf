import * as SecureStore from "expo-secure-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const files = new Map<string, string>();

vi.mock("expo-file-system", () => ({
	Paths: { document: "document" },
	File: class {
		private path: string;
		constructor(...parts: string[]) {
			this.path = parts.join("/");
		}
		get exists() {
			return files.has(this.path);
		}
		textSync() {
			return files.get(this.path);
		}
		writeSync(text: string) {
			files.set(this.path, text);
		}
		delete() {
			files.delete(this.path);
		}
	},
}));

vi.mock("./env", () => ({ env: { apiUrl: "https://api.test.invalid" } }));

const testSession = "test-session";
// Sessions are told apart by their last eight characters.
const nextSession = "session-of-the-next-user";
const KEY = "opnshelf_session_token";

let loadSessionToken: typeof import("./api").loadSessionToken;
let saveSessionToken: typeof import("./api").saveSessionToken;
let endSession: typeof import("./api").endSession;
let cancelPendingSignIn: typeof import("./api").cancelPendingSignIn;

/** A new app process: nothing in memory, storage and files as they were. */
async function restart() {
	vi.resetModules();
	client.token = null;
	({ loadSessionToken, saveSessionToken, endSession, cancelPendingSignIn } =
		await import("./api"));
}

beforeEach(async () => {
	vi.resetAllMocks();
	setSessionTokenMock.mockImplementation((token) => {
		client.token = token;
	});
	files.clear();
	await restart();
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
	it("persists a session, uses it, and wipes the previous saved user", async () => {
		await saveSessionToken(testSession);

		expect(SecureStore.setItemAsync).toHaveBeenCalledWith(KEY, testSession);
		expect(client.token).toBe(testSession);
		expect(
			vi.mocked(SecureStore.setItemAsync).mock.invocationCallOrder[0],
		).toBeLessThan(setSessionTokenMock.mock.invocationCallOrder[0]);
		expect(forgetSavedUserMock).toHaveBeenCalledOnce();
	});

	it("does not wait for that wipe once the token is in use", async () => {
		forgetSavedUserMock.mockReturnValueOnce(new Promise(() => {}));
		const outcome = await Promise.race([
			saveSessionToken(testSession).then(() => "saved"),
			new Promise((resolve) => setTimeout(() => resolve("waiting"), 20)),
		]);
		expect(outcome).toBe("saved");
	});

	it("rejects a failed write without changing in-memory state", async () => {
		const storageError = new Error("test write failure");
		vi.mocked(SecureStore.setItemAsync).mockRejectedValue(storageError);

		await expect(saveSessionToken(testSession)).rejects.toBe(storageError);
		expect(setSessionTokenMock).not.toHaveBeenCalled();
	});
});

describe("session storage that is slow, stuck or refuses", () => {
	let disk: string | null;
	let writes: { value: string | null; land: () => void }[];
	/** Writes to these values wait for `land`; the rest land at once. */
	let held: Set<string | null>;

	const land = async (value: string | null) => {
		held.delete(value);
		for (const write of writes) if (write.value === value) write.land();
		await vi.advanceTimersByTimeAsync(0);
	};
	const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

	beforeEach(async () => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
		disk = testSession;
		writes = [];
		held = new Set();
		const write = (value: string | null) =>
			new Promise<void>((resolve) => {
				const land = () => {
					disk = value;
					resolve();
				};
				writes.push({ value, land });
				if (!held.has(value)) land();
			});
		vi.mocked(SecureStore.getItemAsync).mockImplementation(async () => disk);
		vi.mocked(SecureStore.setItemAsync).mockImplementation((_, value) =>
			write(value),
		);
		vi.mocked(SecureStore.deleteItemAsync).mockImplementation(() =>
			write(null),
		);
		await loadSessionToken();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("does not bring a session back when its save lands after a sign-out", async () => {
		held.add(nextSession);
		const save = saveSessionToken(nextSession);
		const outcome = expect(save).rejects.toThrow("replaced");
		await wait(0);
		cancelPendingSignIn();
		endSession(testSession);
		await wait(2_000);
		await land(nextSession);
		await outcome;

		expect(client.token).toBeNull();
		expect(disk).toBeNull();
		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
	});

	it("keeps a new session when an older delete lands after it", async () => {
		held.add(null);
		endSession(testSession);
		await wait(0);
		const save = saveSessionToken(nextSession);
		await wait(2_000);
		await save;
		await land(null);

		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
	});

	it("lets the sign-in that started last win", async () => {
		held.add("first-session");
		const first = expect(saveSessionToken("first-session")).rejects.toThrow(
			"replaced",
		);
		await wait(0);
		const last = saveSessionToken(nextSession);
		await wait(2_000);
		await last;
		await land("first-session");
		await first;

		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
	});

	it("puts the old session back when the sign-in that won cannot be stored", async () => {
		held.add("first-session");
		const first = expect(saveSessionToken("first-session")).rejects.toThrow(
			"replaced",
		);
		await wait(0);
		vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(
			new Error("full"),
		);
		const last = expect(saveSessionToken(nextSession)).rejects.toThrow("full");
		await land("first-session");
		await Promise.all([first, last]);
		await wait(0);

		expect(client.token).toBe(testSession);
		expect(disk).toBe(testSession);
	});

	it("shares one save between two paths that complete the same sign-in", async () => {
		await Promise.all([
			saveSessionToken(nextSession),
			saveSessionToken(nextSession),
		]);
		expect(writes.map(({ value }) => value)).toEqual([nextSession]);
	});

	it.each([
		["at once", 0],
		["late", 5_000],
	])("lets a sign-in go on when the old session ends, landing %s", async (_, delay) => {
		held.add(nextSession);
		const save = saveSessionToken(nextSession);
		await wait(0);
		expect(endSession(testSession)).toBe(true);
		expect(client.token).toBeNull();
		await wait(delay);
		await land(nextSession);
		await save;
		await wait(0);

		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
		await restart();
		await expect(loadSessionToken()).resolves.toBe(nextSession);
	});

	it("keeps a sign-in when it and the delete of the old session both land late", async () => {
		held.add(nextSession).add(null);
		const save = saveSessionToken(nextSession);
		await wait(0);
		endSession(testSession);
		await wait(2_000);
		await land(nextSession);
		await save;
		await wait(2_000);
		await land(null);

		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
	});

	it("does not restore a replaced sign-in that landed when deletes are refused", async () => {
		held.add(nextSession);
		const outcome = expect(saveSessionToken(nextSession)).rejects.toThrow(
			"replaced",
		);
		await wait(0);
		cancelPendingSignIn();
		endSession(testSession);
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValue(
			new Error("locked"),
		);
		await land(nextSession);
		await outcome;
		await wait(60_000);
		expect(disk).toBe(nextSession);

		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
	});

	it("leaves another session alone", async () => {
		await saveSessionToken(nextSession);
		expect(endSession(testSession)).toBe(false);
		await wait(0);
		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
	});

	it("retries a refused delete", async () => {
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(
			new Error("locked"),
		);
		endSession(testSession);
		expect(client.token).toBeNull();
		await wait(0);
		expect(disk).toBe(testSession);
		// Storage is behind, so the token it still holds must not come back.
		await expect(loadSessionToken()).resolves.toBeNull();
		await wait(1_000);
		expect(disk).toBeNull();
		expect(files.size).toBe(0);
	});

	it.each([
		["refuses", () => Promise.reject(new Error("locked"))],
		["never finishes", () => new Promise<void>(() => {})],
	])("stays signed out after a restart when the delete %s", async (_, fail) => {
		vi.mocked(SecureStore.deleteItemAsync).mockImplementation(fail);
		endSession(testSession);
		await wait(60_000);
		// At once, after 1, 5 and 30 s.
		expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(4);
		expect([...files.values()].join()).not.toContain(testSession);

		vi.mocked(SecureStore.deleteItemAsync).mockImplementation(async () => {
			disk = null;
		});
		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
		await wait(0);
		expect(disk).toBeNull();
		expect(files.size).toBe(0);
	});
});
