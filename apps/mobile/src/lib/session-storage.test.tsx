import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The provider on top of the real token storage. Only SecureStore, the file
// system and the API are fake.
vi.hoisted(() => {
	Object.assign(globalThis, { window: globalThis });
});

const mocks = vi.hoisted(() => ({
	token: null as string | null,
	logout: vi.fn(),
	removePush: vi.fn(),
	me: vi.fn(),
	onUnauthorized: null as ((token: string | null) => void) | null,
	routerReplace: vi.fn(),
	store: new Map<string, string>(),
	files: new Map<string, string>(),
	remove: vi.fn(),
	set: vi.fn(),
}));

vi.mock("expo-secure-store", () => ({
	getItemAsync: async (key: string) => mocks.store.get(key) ?? null,
	setItemAsync: mocks.set,
	deleteItemAsync: mocks.remove,
}));
vi.mock("expo-file-system", () => ({
	Paths: { document: "document" },
	File: class {
		private path: string;
		constructor(...parts: string[]) {
			this.path = parts.join("/");
		}
		get exists() {
			return mocks.files.has(this.path);
		}
		textSync() {
			return mocks.files.get(this.path);
		}
		writeSync(text: string) {
			mocks.files.set(this.path, text);
		}
		delete() {
			mocks.files.delete(this.path);
		}
	},
}));
vi.mock("react-native", () => ({
	AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("@opnshelf/api", async () => ({
	...(await vi.importActual<object>(
		"../../../../packages/api/src/http-errors",
	)),
	authControllerLogout: mocks.logout,
	authControllerMe: mocks.me,
	authControllerMeQueryKey: () => ["auth", "me"],
	authControllerRegister: vi.fn(),
	configureApiClient: vi.fn(),
	setDeviceIdentity: vi.fn(),
	getLoginUrl: vi.fn(),
	getSessionToken: () => mocks.token,
	setSessionToken: (token: string | null) => {
		mocks.token = token;
	},
	setOnUnauthorized: (callback: typeof mocks.onUnauthorized) => {
		mocks.onUnauthorized = callback;
	},
}));
vi.mock("expo-router", () => ({ router: { replace: mocks.routerReplace } }));
vi.mock("expo-web-browser", () => ({ openAuthSessionAsync: vi.fn() }));
vi.mock("@/lib/auth-handoff", () => ({
	beginHandoff: vi.fn(),
	clearHandoff: vi.fn(),
	redeemHandoffCode: vi.fn(),
	pendingRedemption: vi.fn(),
}));
vi.mock("@/lib/posthog", () => ({ posthog: undefined }));
vi.mock("@/lib/push-notifications", () => ({
	removeCurrentPushDevice: () => mocks.removePush(),
}));
vi.mock("@/lib/recent-accounts", () => ({
	loadRecentAccounts: async () => {},
	noteSignInMethod: vi.fn(),
	rememberAccount: vi.fn(),
}));
vi.mock("./device", () => ({ nativeDeviceIdentity: vi.fn() }));
vi.mock("./env", () => ({ env: { apiUrl: "https://api.test.invalid" } }));
vi.mock("../../modules/widget-bridge", () => ({ setWidgetHandle: vi.fn() }));

const KEY = "opnshelf_session_token";
const sessionA = "a-1111-1111";
const sessionB = "b-2222-2222";
const expired = {
	pathname: "/login",
	params: { reason: "session_expired" },
};

let AuthProvider: typeof import("./auth-context").AuthProvider;
let useAuth: typeof import("./auth-context").useAuth;
let auth: ReturnType<typeof useAuth>;
let renderer: ReactTestRenderer;
let queryClient: QueryClient;

function Probe() {
	auth = useAuth();
	return null;
}

const wait = (ms = 1) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

/** A new app process: storage and files as they were, nothing in memory. */
async function launch() {
	vi.resetModules();
	mocks.token = null;
	({ AuthProvider, useAuth } = await import("./auth-context"));
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	await act(async () => {
		renderer = create(
			<QueryClientProvider client={queryClient}>
				<AuthProvider>
					<Probe />
				</AuthProvider>
			</QueryClientProvider>,
		);
	});
	await wait();
}

beforeEach(async () => {
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.spyOn(console, "error").mockImplementation(() => {});
	mocks.store.clear();
	mocks.files.clear();
	mocks.set.mockImplementation(async (key: string, value: string) => {
		mocks.store.set(key, value);
	});
	mocks.remove.mockImplementation(async (key: string) => {
		mocks.store.delete(key);
	});
	mocks.logout.mockResolvedValue({ data: {} });
	mocks.removePush.mockResolvedValue(undefined);
	mocks.me.mockImplementation(async () => ({
		data: { did: `did:${mocks.token}`, handle: "user.test" },
	}));
	await launch();
	await act(async () => {
		await auth.completeSession(sessionA);
	});
	await wait();
	expect(auth.user?.did).toBe(`did:${sessionA}`);
	mocks.routerReplace.mockClear();
});

afterEach(() => {
	act(() => renderer.unmount());
	vi.useRealTimers();
});

describe("a 401 while SecureStore does not delete", () => {
	it.each([
		["refuses", () => Promise.reject(new Error("locked"))],
		["never finishes", () => new Promise<void>(() => {})],
	])("signs out, and again for a later session, when it %s", async (_, fail) => {
		mocks.remove.mockImplementation(fail);
		queryClient.setQueryData(["private"], "a");

		await act(async () => mocks.onUnauthorized?.(sessionA));
		await wait();
		expect(auth.user).toBeNull();
		expect(auth.isLoading).toBe(false);
		expect(queryClient.getQueryData(["private"])).toBeUndefined();
		expect(mocks.routerReplace.mock.calls).toEqual([[expired]]);

		await act(async () => {
			const done = auth.completeSession(sessionB);
			await vi.advanceTimersByTimeAsync(5_000);
			await done;
		});
		expect(auth.user?.did).toBe(`did:${sessionB}`);
		expect(mocks.store.get(KEY)).toBe(sessionB);

		await act(async () => mocks.onUnauthorized?.(sessionB));
		await wait();
		expect(auth.user).toBeNull();
		expect(mocks.routerReplace.mock.calls).toEqual([[expired], [expired]]);

		act(() => renderer.unmount());
		mocks.me.mockClear();
		await launch();
		expect(mocks.store.get(KEY)).toBe(sessionB);
		expect(auth.user).toBeNull();
		expect(auth.isLoading).toBe(false);
		expect(mocks.me).not.toHaveBeenCalled();
	});
});

describe("a sign-out and a sign-in at the same time", () => {
	it("signs A out at once and keeps B while A's session is still being revoked", async () => {
		mocks.removePush.mockReturnValue(new Promise(() => {}));
		mocks.logout.mockReturnValue(new Promise(() => {}));
		queryClient.setQueryData(["private"], "a");
		await act(async () => {
			await auth.signOut();
		});
		// Nothing below waits for the server or for push clean-up.
		expect(auth.user).toBeNull();
		expect(mocks.store.has(KEY)).toBe(false);
		expect(queryClient.getQueryData(["private"])).toBeUndefined();
		expect(mocks.routerReplace.mock.calls).toEqual([["/login"]]);

		await act(async () => {
			await auth.completeSession(sessionB);
		});
		await wait(10_000);
		expect(auth.user?.did).toBe(`did:${sessionB}`);
		expect(mocks.store.get(KEY)).toBe(sessionB);
		expect(mocks.routerReplace).toHaveBeenCalledOnce();
	});

	it("shows B at once when B signs in while A is still active", async () => {
		await act(async () => {
			await auth.completeSession(sessionB);
		});
		expect(auth.user?.did).toBe(`did:${sessionB}`);
	});

	it("revokes A, not B, when B signs in before the logout request", async () => {
		mocks.removePush.mockReturnValue(new Promise(() => {}));
		await act(async () => {
			await auth.signOut();
			await auth.completeSession(sessionB);
			await vi.advanceTimersByTimeAsync(2_000);
		});
		expect(mocks.token).toBe(sessionB);
		expect(mocks.logout).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: { Authorization: `Bearer ${sessionA}` },
			}),
		);
	});

	it("lets B sign out while A's sign-out is still pending", async () => {
		mocks.logout.mockReturnValueOnce(new Promise(() => {}));
		await act(async () => {
			void auth.signOut();
			await vi.advanceTimersByTimeAsync(1);
			await auth.completeSession(sessionB);
			await auth.signOut();
		});
		expect(auth.user).toBeNull();
		expect(mocks.store.has(KEY)).toBe(false);
	});

	it("stays signed out when a slow sign-in lands after the sign-out", async () => {
		let landSave!: () => void;
		mocks.set.mockImplementation(
			(key: string, value: string) =>
				new Promise<void>((resolve) => {
					landSave = () => {
						mocks.store.set(key, value);
						resolve();
					};
				}),
		);
		await act(async () => {
			const signIn = auth.completeSession(sessionB).catch(() => "replaced");
			await vi.advanceTimersByTimeAsync(1);
			await auth.signOut();
			await vi.advanceTimersByTimeAsync(1_000);
			landSave();
			expect(await signIn).toBe("replaced");
		});
		await wait();
		expect(auth.user).toBeNull();
		expect(mocks.store.has(KEY)).toBe(false);
	});
});
