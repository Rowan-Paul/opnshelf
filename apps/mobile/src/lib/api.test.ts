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
const nextSession = "session-of-the-next-user";
const KEY = "opnshelf_session_token";
const WRITE_TIMEOUT_MS = 5_000;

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
		endSession();
		await wait(WRITE_TIMEOUT_MS);
		await land(nextSession);
		await outcome;

		expect(client.token).toBeNull();
		expect(disk).toBeNull();
		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
	});

	it("keeps a new session when an older delete lands after it", async () => {
		held.add(null);
		endSession();
		await wait(0);
		const save = saveSessionToken(nextSession);
		await wait(WRITE_TIMEOUT_MS);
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
		await wait(WRITE_TIMEOUT_MS);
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
		["later", 4_000],
	])("lets a sign-in go on when the old session ends, landing %s", async (_, delay) => {
		held.add(nextSession);
		const save = saveSessionToken(nextSession);
		await wait(0);
		endSession();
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

	it("retries putting the session in use back after an old delete landed", async () => {
		held.add(null);
		endSession();
		await wait(WRITE_TIMEOUT_MS);
		await saveSessionToken(nextSession);
		vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(
			new Error("locked"),
		);
		await land(null);
		expect(disk).toBeNull();
		await wait(1_000);

		expect(client.token).toBe(nextSession);
		expect(disk).toBe(nextSession);
		await restart();
		await expect(loadSessionToken()).resolves.toBe(nextSession);
	});

	it("gives up on a save that hangs, and ignores it when it lands later", async () => {
		held.add(nextSession);
		const outcome = expect(saveSessionToken(nextSession)).rejects.toThrow(
			"did not answer",
		);
		await wait(WRITE_TIMEOUT_MS);
		await outcome;
		await land(nextSession);

		expect(client.token).toBe(testSession);
		expect(disk).toBe(testSession);

		// The next attempt starts from scratch.
		await saveSessionToken(nextSession);
		expect(client.token).toBe(nextSession);
	});

	it("does not restore a replaced sign-in that landed when deletes are refused", async () => {
		held.add(nextSession);
		const outcome = expect(saveSessionToken(nextSession)).rejects.toThrow(
			"replaced",
		);
		await wait(0);
		cancelPendingSignIn();
		endSession();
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

	it("stays signed out when the app dies right after a cancelled sign-in was written", async () => {
		held.add(nextSession);
		void saveSessionToken(nextSession).catch(() => {});
		await wait(0);
		cancelPendingSignIn();
		endSession();
		// The native write lands, but no more JavaScript runs in this process.
		disk = nextSession;

		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
		await wait(0);
		expect(client.token).toBeNull();
		expect(disk).toBeNull();
	});

	it("asks for a sign-in when the app dies before the next one completed", async () => {
		endSession();
		await wait(0);
		held.add(nextSession);
		void saveSessionToken(nextSession);
		await wait(0);
		disk = nextSession;

		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();

		// Completing one makes its token count again.
		held.clear();
		await saveSessionToken(nextSession);
		await restart();
		await expect(loadSessionToken()).resolves.toBe(nextSession);
	});

	it("keeps a new session when an old delete is retried after it", async () => {
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(
			new Error("locked"),
		);
		endSession();
		await wait(0);
		await saveSessionToken(nextSession);
		await wait(60_000);
		expect(disk).toBe(nextSession);
		await restart();
		await expect(loadSessionToken()).resolves.toBe(nextSession);
	});

	it("stops using the token before it notes the sign-out", () => {
		let tokenWhenNoted: string | null | undefined;
		vi.spyOn(files, "set").mockImplementationOnce(() => {
			tokenWhenNoted = client.token;
			throw new Error("disk full");
		});
		endSession();
		expect(tokenWhenNoted).toBeNull();
	});

	it("retries a refused delete", async () => {
		vi.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(
			new Error("locked"),
		);
		endSession();
		expect(client.token).toBeNull();
		await wait(0);
		expect(disk).toBe(testSession);
		// Storage is behind, so the token it still holds must not come back.
		await expect(loadSessionToken()).resolves.toBeNull();
		await wait(1_000);
		expect(disk).toBeNull();
	});

	it.each([
		["refuses", () => Promise.reject(new Error("locked"))],
		["never finishes", () => new Promise<void>(() => {})],
	])("stays signed out after a restart when the delete %s", async (_, fail) => {
		vi.mocked(SecureStore.deleteItemAsync).mockImplementation(fail);
		endSession();
		await wait(60_000);
		// At once, after 1, 5 and 30 s.
		expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(4);

		vi.mocked(SecureStore.deleteItemAsync).mockImplementation(async () => {
			disk = null;
		});
		await restart();
		await expect(loadSessionToken()).resolves.toBeNull();
		await wait(0);
		expect(disk).toBeNull();
	});
});
