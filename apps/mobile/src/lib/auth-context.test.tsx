import type { RegisterDto, UserDto } from "@opnshelf/api";
import {
	QueryClient,
	QueryClientProvider,
	QueryObserver,
} from "@tanstack/react-query";
import type { ReactTestRenderer } from "react-test-renderer";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./auth-context";
import { NoPendingHandoffError } from "./handoff-error";

// React Query only polls where `window` exists, as it does in React Native.
vi.hoisted(() => {
	Object.assign(globalThis, { window: globalThis });
});

const mocks = vi.hoisted(() => ({
	authControllerLogout: vi.fn(),
	authControllerMe: vi.fn(),
	authControllerRegister: vi.fn(),
	beginHandoff: vi.fn(),
	clearHandoff: vi.fn(),
	getLoginUrl: vi.fn(),
	getSessionToken: vi.fn(),
	loadSessionToken: vi.fn(),
	openAuthSessionAsync: vi.fn(),
	redeemHandoffCode: vi.fn(),
	pendingRedemption: vi.fn(),
	posthogCapture: vi.fn(),
	posthogIdentify: vi.fn(),
	posthogReset: vi.fn(),
	removeCurrentPushDevice: vi.fn(),
	routerReplace: vi.fn(),
	saveSessionToken: vi.fn(),
	setOnUnauthorized: vi.fn(),
	setWidgetHandle: vi.fn(),
	rememberAccount: vi.fn(),
	loadSavedUser: vi.fn(),
	saveConfirmedUser: vi.fn(),
	appStateListeners: new Set<(state: string) => void>(),
}));

vi.mock("react-native", () => ({
	AppState: {
		addEventListener: (_: string, listener: (state: string) => void) => {
			mocks.appStateListeners.add(listener);
			return { remove: () => mocks.appStateListeners.delete(listener) };
		},
	},
}));

vi.mock("@/lib/saved-user", () => ({
	loadSavedUser: mocks.loadSavedUser,
	saveConfirmedUser: mocks.saveConfirmedUser,
}));

vi.mock("@opnshelf/api", async () => ({
	...(await vi.importActual<object>(
		"../../../../packages/api/src/http-errors",
	)),
	authControllerLogout: mocks.authControllerLogout,
	authControllerMe: mocks.authControllerMe,
	authControllerMeQueryKey: () => ["auth", "me"],
	authControllerRegister: mocks.authControllerRegister,
	getLoginUrl: mocks.getLoginUrl,
	getSessionToken: mocks.getSessionToken,
	setOnUnauthorized: mocks.setOnUnauthorized,
}));

vi.mock("expo-router", () => ({
	router: { replace: mocks.routerReplace },
}));

vi.mock("expo-web-browser", () => ({
	openAuthSessionAsync: mocks.openAuthSessionAsync,
}));

vi.mock("@/lib/auth-handoff", () => ({
	beginHandoff: mocks.beginHandoff,
	clearHandoff: mocks.clearHandoff,
	redeemHandoffCode: mocks.redeemHandoffCode,
	pendingRedemption: mocks.pendingRedemption,
}));

vi.mock("@/lib/api", () => ({
	loadSessionToken: mocks.loadSessionToken,
	saveSessionToken: mocks.saveSessionToken,
}));

vi.mock("@/lib/posthog", () => ({
	posthog: {
		capture: mocks.posthogCapture,
		identify: mocks.posthogIdentify,
		reset: mocks.posthogReset,
	},
}));

vi.mock("@/lib/push-notifications", () => ({
	removeCurrentPushDevice: mocks.removeCurrentPushDevice,
}));

vi.mock("@/lib/recent-accounts", () => ({
	loadRecentAccounts: vi.fn().mockResolvedValue(undefined),
	noteSignInMethod: vi.fn(),
	rememberAccount: mocks.rememberAccount,
}));

vi.mock("../../modules/widget-bridge", () => ({
	setWidgetHandle: mocks.setWidgetHandle,
}));

const testUser = {
	did: "did:example:test-user",
} as UserDto;

const nextUser = {
	did: "did:example:next-user",
} as UserDto;

function AuthProbe({
	onRender,
}: {
	onRender: (auth: ReturnType<typeof useAuth>) => void;
}) {
	const auth = useAuth();
	onRender(auth);
	return null;
}

function createQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
}

async function renderAuth(queryClient = createQueryClient()) {
	let currentAuth: ReturnType<typeof useAuth> | undefined;
	let renderer: ReactTestRenderer;

	await act(async () => {
		renderer = create(
			<QueryClientProvider client={queryClient}>
				<AuthProvider>
					<AuthProbe onRender={(auth) => (currentAuth = auth)} />
				</AuthProvider>
			</QueryClientProvider>,
		);
	});

	return {
		get auth() {
			if (!currentAuth) throw new Error("AuthProvider did not render");
			return currentAuth;
		},
		queryClient,
		unmount: () => act(() => renderer.unmount()),
	};
}

function seedIdentityCaches(queryClient: QueryClient) {
	queryClient.setQueryData(["account-a", "shelf"], { id: "private-a" });
	queryClient.setQueryData(["public", "trending"], { id: "public" });
	queryClient.getMutationCache().build(queryClient, {
		mutationKey: ["account-a", "update-shelf"],
		mutationFn: async () => undefined,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.removeCurrentPushDevice.mockResolvedValue(undefined);
	mocks.authControllerLogout.mockResolvedValue({ data: {} });
	mocks.getSessionToken.mockReturnValue(null);
	mocks.loadSessionToken.mockResolvedValue(null);
	mocks.loadSavedUser.mockResolvedValue(null);
	mocks.pendingRedemption.mockReturnValue(null);
	mocks.saveSessionToken.mockResolvedValue(undefined);
	mocks.authControllerMe.mockResolvedValue({ data: nextUser });
	mocks.beginHandoff.mockResolvedValue(null);
	mocks.clearHandoff.mockResolvedValue(undefined);
	mocks.getLoginUrl.mockReturnValue("https://api.test.invalid/auth/login");
	mocks.openAuthSessionAsync.mockResolvedValue({ type: "cancel" });
});

describe("mobile handoff code", () => {
	it("starts login with the backend-issued challenge in the URL", async () => {
		mocks.beginHandoff.mockResolvedValue("challenge");
		const harness = await renderAuth();

		await act(async () => {
			await harness.auth.login(" alice.test ");
		});

		expect(mocks.getLoginUrl).toHaveBeenCalledWith(
			"alice.test",
			expect.anything(),
			"mobile",
			"challenge",
		);
		expect(mocks.openAuthSessionAsync).toHaveBeenCalledWith(
			"https://api.test.invalid/auth/login",
			"opnshelf://auth/complete",
		);

		harness.unmount();
	});

	it("starts login without a challenge when the backend cannot issue one", async () => {
		const harness = await renderAuth();

		await act(async () => {
			await harness.auth.login("alice.test");
		});

		expect(mocks.getLoginUrl).toHaveBeenCalledWith(
			"alice.test",
			expect.anything(),
			"mobile",
			undefined,
		);

		harness.unmount();
	});

	it("redeems a code from the redirect before installing the session", async () => {
		mocks.openAuthSessionAsync.mockResolvedValue({
			type: "success",
			url: "opnshelf://auth/complete?code=handoff-code",
		});
		mocks.redeemHandoffCode.mockResolvedValue("exchanged-session");
		const harness = await renderAuth();

		let completed: boolean | undefined;
		await act(async () => {
			completed = await harness.auth.runAuthorizationUrl(
				"https://pds.test/authorize",
			);
		});

		expect(completed).toBe(true);
		expect(mocks.redeemHandoffCode).toHaveBeenCalledWith("handoff-code");
		expect(mocks.saveSessionToken).toHaveBeenCalledWith("exchanged-session");
		expect(harness.queryClient.getQueryData(["auth", "me"])).toEqual(nextUser);

		harness.unmount();
	});

	// The scenario none of these tests modelled until it shipped three times:
	// Android delivers the redirect to the auth/complete deep-link route, the
	// browser closes without resolving here, and that route completes the
	// sign-in a moment later. Reporting failure the instant the browser closes
	// is what produced "Sign-in wasn't completed" on a successful sign-in.
	describe("when the deep-link route completes the sign-in instead", () => {
		beforeEach(() => {
			mocks.openAuthSessionAsync.mockResolvedValue({ type: "dismiss" });
		});

		it("reports success once the other path lands a session", async () => {
			// The deep-link route lands its session while the browser is closing.
			let stored: string | null = null;
			mocks.loadSessionToken.mockImplementation(async () => stored);
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				stored = "session-from-the-deep-link";
				return { type: "dismiss" };
			});
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			expect(completed).toBe(true);
			harness.unmount();
		});

		it("leaves the handoff alone while that is still possible", async () => {
			let stored: string | null = null;
			mocks.loadSessionToken.mockImplementation(async () => stored);
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				stored = "session-from-the-deep-link";
				return { type: "dismiss" };
			});
			const harness = await renderAuth();

			await act(async () => {
				await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});

			// Clearing it here would take the verifier the deep-link route is
			// about to redeem with.
			expect(mocks.clearHandoff).not.toHaveBeenCalled();
			harness.unmount();
		});

		it("does not mistake a stale token for a completed sign-in", async () => {
			// A token can outlive its session: a non-401 failure on `me` leaves
			// the app signed out with the token still in SecureStore. Returning
			// true here sends a cancelling user back to a signed-out home screen.
			mocks.loadSessionToken.mockResolvedValue("stale-token-from-last-time");
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			expect(completed).toBe(false);
			harness.unmount();
		});

		it("waits for an exchange that outlasts the settle budget", async () => {
			// The budget is a timeout, not a join: on a slow network the other
			// path's exchange can take longer than it, and the user would be told
			// sign-in failed while it was still succeeding.
			let stored: string | null = null;
			let finish!: () => void;
			const exchange = new Promise<string>((resolve) => {
				finish = () => {
					stored = "session-from-the-deep-link";
					resolve("session-from-the-deep-link");
				};
			});
			mocks.loadSessionToken.mockImplementation(async () => stored);
			mocks.pendingRedemption.mockReturnValue(exchange);
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				// Longer than SETTLE_TIMEOUT_MS: polling alone would have given up.
				setTimeout(finish, 4000);
				return { type: "dismiss" };
			});
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			expect(completed).toBe(true);
			harness.unmount();
		}, 10_000);

		it("still reports failure when no session ever lands", async () => {
			mocks.loadSessionToken.mockResolvedValue(null);
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			expect(completed).toBe(false);
			expect(mocks.clearHandoff).toHaveBeenCalled();
			harness.unmount();
		});
	});

	// Android can deliver the redirect to the auth/complete deep link *and*
	// resolve this auth session. Both race for one verifier, so either may find
	// nothing left to redeem on a sign-in that actually worked.
	describe("when something else already claimed the handoff", () => {
		beforeEach(() => {
			mocks.openAuthSessionAsync.mockResolvedValue({
				type: "success",
				url: "opnshelf://auth/complete?code=handoff-code",
			});
			mocks.redeemHandoffCode.mockRejectedValue(
				new NoPendingHandoffError("No pending sign-in to complete"),
			);
		});

		it("reports success when a session did land", async () => {
			// The other path redeems the code and stores its session, so this one
			// finds the verifier gone and a token that was not there before.
			let stored: string | null = null;
			mocks.loadSessionToken.mockImplementation(async () => stored);
			mocks.redeemHandoffCode.mockImplementation(async () => {
				stored = "session-from-the-other-path";
				throw new NoPendingHandoffError("No pending sign-in to complete");
			});
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			expect(completed).toBe(true);
			harness.unmount();
		});

		it("reports no completion rather than a failure when none did", async () => {
			mocks.loadSessionToken.mockResolvedValue(null);
			const harness = await renderAuth();

			let completed: boolean | undefined;
			await act(async () => {
				completed = await harness.auth.runAuthorizationUrl(
					"https://pds.test/authorize",
				);
			});

			// Neither true nor a throw: claiming success would route to a
			// signed-out home screen, and throwing would report a failure the
			// deep-link route may be about to resolve.
			expect(completed).toBe(false);
			harness.unmount();
		});
	});

	it("still surfaces a redemption failure that is not a lost race", async () => {
		mocks.openAuthSessionAsync.mockResolvedValue({
			type: "success",
			url: "opnshelf://auth/complete?code=handoff-code",
		});
		mocks.redeemHandoffCode.mockRejectedValue(new Error("exchange exploded"));
		mocks.loadSessionToken.mockResolvedValue("a-session");
		const harness = await renderAuth();

		await expect(
			act(async () => {
				await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			}),
		).rejects.toThrow("exchange exploded");

		harness.unmount();
	});

	it("still accepts the legacy session redirect and drops any pending verifier", async () => {
		mocks.openAuthSessionAsync.mockResolvedValue({
			type: "success",
			url: "opnshelf://auth/complete?session=legacy-session",
		});
		const harness = await renderAuth();

		await act(async () => {
			await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
		});

		expect(mocks.redeemHandoffCode).not.toHaveBeenCalled();
		expect(mocks.clearHandoff).toHaveBeenCalled();
		expect(mocks.saveSessionToken).toHaveBeenCalledWith("legacy-session");

		harness.unmount();
	});

	it("drops the pending verifier when the browser flow is cancelled or fails", async () => {
		const harness = await renderAuth();

		await act(async () => {
			await expect(
				harness.auth.runAuthorizationUrl("https://pds.test/authorize"),
			).resolves.toBe(false);
		});
		expect(mocks.clearHandoff).toHaveBeenCalledTimes(1);

		mocks.openAuthSessionAsync.mockResolvedValue({
			type: "success",
			url: "opnshelf://auth/complete?error=callback_failed",
		});
		await act(async () => {
			await expect(
				harness.auth.runAuthorizationUrl("https://pds.test/authorize"),
			).rejects.toThrow("Auth flow failed: callback_failed");
		});
		expect(mocks.clearHandoff).toHaveBeenCalledTimes(2);
		expect(mocks.saveSessionToken).not.toHaveBeenCalled();

		harness.unmount();
	});

	it("completes a deep-linked handoff code through completeHandoff", async () => {
		mocks.redeemHandoffCode.mockResolvedValue("deep-linked-session");
		const harness = await renderAuth();

		await act(async () => {
			await harness.auth.completeHandoff("handoff-code");
		});

		expect(mocks.redeemHandoffCode).toHaveBeenCalledWith("handoff-code");
		expect(mocks.saveSessionToken).toHaveBeenCalledWith("deep-linked-session");

		harness.unmount();
	});
});

describe("AuthProvider", () => {
	it("settles signed out without requesting me when session restoration fails", async () => {
		mocks.loadSessionToken.mockRejectedValue(new Error("test restore failure"));
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
		const harness = await renderAuth();

		expect(harness.auth.isLoading).toBe(false);
		expect(harness.auth.isAuthenticated).toBe(false);
		expect(mocks.authControllerMe).not.toHaveBeenCalled();
		expect(consoleError).toHaveBeenCalledWith(
			"Failed to restore the persisted session",
		);
		expect(consoleError.mock.calls[0]).toHaveLength(1);

		harness.unmount();
	});

	it("does not clear auth state or navigate when sign-out storage deletion fails", async () => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.saveSessionToken.mockRejectedValue(new Error("test delete failure"));
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		const harness = await renderAuth();
		await act(async () => {
			await vi.waitFor(() => expect(harness.auth.isAuthenticated).toBe(true));
		});
		const cancelQueries = vi.spyOn(harness.queryClient, "cancelQueries");
		const clear = vi.spyOn(harness.queryClient, "clear");

		await expect(harness.auth.signOut()).rejects.toThrow("test delete failure");
		expect(harness.auth.isAuthenticated).toBe(true);
		expect(mocks.posthogReset).not.toHaveBeenCalled();
		expect(cancelQueries).not.toHaveBeenCalled();
		expect(clear).not.toHaveBeenCalled();
		expect(mocks.routerReplace).not.toHaveBeenCalled();

		harness.unmount();
	});

	it("cancels work and clears every cache before explicit sign-out navigation", async () => {
		const harness = await renderAuth();
		seedIdentityCaches(harness.queryClient);
		let wasAborted = false;
		const inFlight = harness.queryClient
			.fetchQuery({
				queryKey: ["account-a", "in-flight"],
				queryFn: ({ signal }) =>
					new Promise<never>((_resolve, reject) => {
						signal.addEventListener("abort", () => {
							wasAborted = true;
							reject(new Error("aborted"));
						});
					}),
			})
			.catch(() => undefined);
		const cancelQueries = vi.spyOn(harness.queryClient, "cancelQueries");
		const clear = vi.spyOn(harness.queryClient, "clear");

		await act(async () => harness.auth.signOut());
		await inFlight;

		expect(wasAborted).toBe(true);
		expect(cancelQueries).toHaveBeenCalledOnce();
		expect(clear).toHaveBeenCalledOnce();
		expect(cancelQueries.mock.invocationCallOrder[0]).toBeLessThan(
			clear.mock.invocationCallOrder[0],
		);
		expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.routerReplace.mock.invocationCallOrder[0],
		);
		expect(
			harness.queryClient.getQueryData(["account-a", "shelf"]),
		).toBeUndefined();
		expect(
			harness.queryClient.getQueryData(["public", "trending"]),
		).toBeUndefined();
		expect(
			harness.queryClient.getQueryData(["account-a", "in-flight"]),
		).toBeUndefined();
		expect(harness.queryClient.getMutationCache().getAll()).toHaveLength(0);

		harness.unmount();
	});

	it("clears an expired identity once before navigating on concurrent 401s", async () => {
		mocks.loadSessionToken.mockResolvedValue("expired-session");
		mocks.getSessionToken.mockReturnValue("expired-session");
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		const harness = await renderAuth();
		seedIdentityCaches(harness.queryClient);
		const cancelQueries = vi.spyOn(harness.queryClient, "cancelQueries");
		const clear = vi.spyOn(harness.queryClient, "clear");
		const unauthorized = mocks.setOnUnauthorized.mock.calls.at(-1)?.[0];

		expect(unauthorized).toBeTypeOf("function");
		await act(async () => {
			unauthorized();
			unauthorized();
			await vi.waitFor(() =>
				expect(mocks.routerReplace).toHaveBeenCalledOnce(),
			);
		});

		expect(mocks.saveSessionToken).toHaveBeenCalledTimes(1);
		expect(cancelQueries).toHaveBeenCalledOnce();
		expect(clear).toHaveBeenCalledOnce();
		expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.routerReplace.mock.invocationCallOrder[0],
		);
		expect(mocks.routerReplace).toHaveBeenCalledWith({
			pathname: "/login",
			params: { reason: "session_expired" },
		});
		expect(
			harness.queryClient.getQueryData(["account-a", "shelf"]),
		).toBeUndefined();
		expect(
			harness.queryClient.getQueryData(["public", "trending"]),
		).toBeUndefined();
		expect(harness.queryClient.getMutationCache().getAll()).toHaveLength(0);

		harness.unmount();
	});

	describe("401s around a permission change", () => {
		// The callback revokes the old session before the app holds the new one,
		// so requests in between 401. Logging out there sent onboarding back to
		// the login screen and then restarted it at Welcome.
		it("ignores a 401 for a token that has since been replaced", async () => {
			mocks.loadSessionToken.mockResolvedValue("new-session");
			mocks.getSessionToken.mockReturnValue("new-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			const harness = await renderAuth();
			const unauthorized = mocks.setOnUnauthorized.mock.calls.at(-1)?.[0];

			await act(async () => {
				unauthorized("old-session");
			});

			expect(mocks.saveSessionToken).not.toHaveBeenCalled();
			expect(mocks.routerReplace).not.toHaveBeenCalled();
			harness.unmount();
		});

		it("ignores a 401 while a signed-in user is re-authorizing", async () => {
			mocks.loadSessionToken.mockResolvedValue("old-session");
			mocks.getSessionToken.mockReturnValue("old-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			let finishBrowser!: (result: { type: string; url?: string }) => void;
			mocks.openAuthSessionAsync.mockReturnValue(
				new Promise((resolve) => {
					finishBrowser = resolve;
				}),
			);
			const harness = await renderAuth();
			const unauthorized = mocks.setOnUnauthorized.mock.calls.at(-1)?.[0];

			let flow!: Promise<boolean>;
			await act(async () => {
				flow = harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});
			await vi.waitFor(() =>
				expect(mocks.openAuthSessionAsync).toHaveBeenCalled(),
			);
			await act(async () => {
				unauthorized("old-session");
			});
			expect(mocks.routerReplace).not.toHaveBeenCalled();

			mocks.redeemHandoffCode.mockResolvedValue("new-session");
			// Like the real client, persisting a token makes it the current one.
			mocks.saveSessionToken.mockImplementation(async (token) => {
				mocks.getSessionToken.mockReturnValue(token);
			});
			await act(async () => {
				finishBrowser({
					type: "success",
					url: "opnshelf://auth/complete?code=handoff-code",
				});
				await flow;
			});
			// The rejected token was replaced, so the held-back 401 is moot.
			expect(mocks.routerReplace).not.toHaveBeenCalled();
			harness.unmount();
		});

		it("expires the session when re-authorization ends without replacing a rejected token", async () => {
			mocks.loadSessionToken.mockResolvedValue("old-session");
			mocks.getSessionToken.mockReturnValue("old-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			const harness = await renderAuth();
			const unauthorized = mocks.setOnUnauthorized.mock.calls.at(-1)?.[0];
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				unauthorized("old-session");
				return { type: "cancel" };
			});

			await act(async () => {
				await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});

			await vi.waitFor(() =>
				expect(mocks.routerReplace).toHaveBeenCalledWith({
					pathname: "/login",
					params: { reason: "session_expired" },
				}),
			);
			harness.unmount();
		});

		it("lets the deep-link route claim a re-authorization that already settled", async () => {
			// Android can deliver its duplicate redirect after the auth session
			// finished; the route must still return to the caller.
			mocks.loadSessionToken.mockResolvedValue("old-session");
			mocks.getSessionToken.mockReturnValue("old-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			mocks.redeemHandoffCode.mockResolvedValue("new-session");
			mocks.openAuthSessionAsync.mockResolvedValue({
				type: "success",
				url: "opnshelf://auth/complete?code=handoff-code",
			});
			const harness = await renderAuth();

			await act(async () => {
				await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});

			expect(harness.auth.consumeReauthorization()).toBe(true);
			expect(harness.auth.consumeReauthorization()).toBe(false);
			harness.unmount();
		});

		it("waits for a deep-link handoff still installing before expiring", async () => {
			// Android: the auth session settles while the route's exchange is still
			// running. The held-back 401 must not log out the session it installs.
			mocks.loadSessionToken.mockResolvedValue("old-session");
			mocks.getSessionToken.mockReturnValue("old-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			mocks.saveSessionToken.mockImplementation(async (token) => {
				mocks.getSessionToken.mockReturnValue(token);
			});
			let finishExchange!: (sessionId: string) => void;
			mocks.redeemHandoffCode.mockReturnValue(
				new Promise((resolve) => {
					finishExchange = resolve;
				}),
			);
			const harness = await renderAuth();
			const unauthorized = mocks.setOnUnauthorized.mock.calls.at(-1)?.[0];
			let routeHandoff!: Promise<unknown>;
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				unauthorized("old-session");
				routeHandoff = harness.auth.completeHandoff("handoff-code");
				return { type: "dismiss" };
			});
			mocks.loadSessionToken
				.mockResolvedValueOnce("old-session")
				.mockResolvedValue("old-session");

			let flow!: Promise<boolean>;
			await act(async () => {
				flow = harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 3200));
			});
			await act(async () => {
				finishExchange("new-session");
				await routeHandoff;
				await flow;
			});

			expect(mocks.getSessionToken()).toBe("new-session");
			expect(mocks.routerReplace).not.toHaveBeenCalled();
			harness.unmount();
		});

		it("drops an unclaimed re-authorization when a new flow starts", async () => {
			mocks.loadSessionToken.mockResolvedValueOnce("old-session");
			mocks.getSessionToken.mockReturnValue("old-session");
			mocks.authControllerMe.mockResolvedValue({ data: testUser });
			const harness = await renderAuth();
			await act(async () => {
				await harness.auth.runAuthorizationUrl("https://pds.test/authorize");
			});

			mocks.loadSessionToken.mockResolvedValue(null);
			await act(async () => {
				await harness.auth.login();
			});

			expect(harness.auth.consumeReauthorization()).toBe(false);
			harness.unmount();
		}, 10_000);

		it("does not treat a signed-out login as a re-authorization", async () => {
			let reauthorizing: boolean | undefined;
			mocks.openAuthSessionAsync.mockImplementation(async () => {
				reauthorizing = harness.auth.consumeReauthorization();
				return { type: "cancel" };
			});
			const harness = await renderAuth();

			await act(async () => {
				await harness.auth.login();
			});

			expect(reauthorizing).toBe(false);
			expect(harness.auth.consumeReauthorization()).toBe(false);
			harness.unmount();
		});
	});

	it("clears account A before completing account B and keeps B's me data", async () => {
		const harness = await renderAuth();
		seedIdentityCaches(harness.queryClient);
		mocks.authControllerMe.mockImplementation(async () => {
			expect(harness.queryClient.getQueryData(["account-a", "shelf"])).toBe(
				undefined,
			);
			expect(harness.queryClient.getMutationCache().getAll()).toHaveLength(0);
			return { data: nextUser };
		});

		await act(async () => {
			await harness.auth.completeSession("account-b-session");
		});

		expect(mocks.saveSessionToken).toHaveBeenCalledWith("account-b-session");
		expect(harness.queryClient.getQueryData(["auth", "me"])).toEqual(nextUser);
		expect(mocks.posthogIdentify).toHaveBeenCalledWith(nextUser.did);
		// Offered on the login screen once this session ends.
		expect(mocks.rememberAccount).toHaveBeenCalledWith(nextUser);

		harness.unmount();
	});

	it("clears account A before installing a registered account B", async () => {
		const harness = await renderAuth();
		seedIdentityCaches(harness.queryClient);
		mocks.authControllerRegister.mockResolvedValue({
			data: { sessionId: "registered-b-session" },
		});
		mocks.authControllerMe.mockImplementation(async () => {
			expect(harness.queryClient.getQueryData(["account-a", "shelf"])).toBe(
				undefined,
			);
			expect(harness.queryClient.getMutationCache().getAll()).toHaveLength(0);
			return { data: nextUser };
		});

		await act(async () => {
			await harness.auth.register({} as RegisterDto);
		});

		expect(mocks.saveSessionToken).toHaveBeenCalledWith("registered-b-session");
		expect(harness.queryClient.getQueryData(["auth", "me"])).toEqual(nextUser);
		expect(mocks.posthogCapture).not.toHaveBeenCalledWith(
			"user_signed_up",
			expect.anything(),
		);

		harness.unmount();
	});

	it("revokes the server session before clearing local state", async () => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		const harness = await renderAuth();
		await act(async () => {
			await vi.waitFor(() => expect(harness.auth.isAuthenticated).toBe(true));
		});
		const clear = vi.spyOn(harness.queryClient, "clear");

		await act(async () => harness.auth.signOut());

		expect(mocks.authControllerLogout).toHaveBeenCalledWith(
			expect.objectContaining({ throwOnError: true }),
		);
		expect(mocks.authControllerLogout.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.saveSessionToken.mock.invocationCallOrder[0],
		);
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(mocks.posthogReset).toHaveBeenCalledOnce();
		expect(clear).toHaveBeenCalledOnce();
		expect(mocks.routerReplace).toHaveBeenCalledWith("/login");

		harness.unmount();
	});

	it("joins a sign-out that is already pending, then allows a later one", async () => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		const harness = await renderAuth();

		await act(async () => {
			await Promise.all([harness.auth.signOut(), harness.auth.signOut()]);
		});
		expect(mocks.authControllerLogout).toHaveBeenCalledOnce();
		expect(mocks.routerReplace).toHaveBeenCalledOnce();

		await act(async () => harness.auth.signOut());
		expect(mocks.authControllerLogout).toHaveBeenCalledTimes(2);
		harness.unmount();
	});

	it("finishes sign-out when push cleanup stalls", async () => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		mocks.removeCurrentPushDevice.mockReturnValue(new Promise(() => {}));
		const harness = await renderAuth();
		await act(async () => harness.auth.signOut());
		expect(mocks.authControllerLogout).toHaveBeenCalled();
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(mocks.routerReplace).toHaveBeenCalledWith("/login");
		harness.unmount();
	});

	it("clears local state when the server reports an already-invalid session", async () => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.authControllerLogout.mockRejectedValue({
			statusCode: 401,
			message: "Unauthorized",
		});
		const harness = await renderAuth();
		const clear = vi.spyOn(harness.queryClient, "clear");

		await act(async () => harness.auth.signOut());

		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(clear).toHaveBeenCalledOnce();
		expect(mocks.routerReplace).toHaveBeenCalledWith("/login");

		harness.unmount();
	});

	it.each([
		new TypeError("network unavailable"),
		{ statusCode: 503, message: "Unavailable" },
	])("clears local state even when server logout fails (%o)", async (logoutError) => {
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.authControllerLogout.mockRejectedValue(logoutError);
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
		const harness = await renderAuth();
		const clear = vi.spyOn(harness.queryClient, "clear");

		// Best-effort revocation: an offline user must still be able to sign out
		// locally; the server session expires by TTL.
		await act(async () => harness.auth.signOut());

		expect(consoleError).toHaveBeenCalledWith(
			"Failed to revoke the server session",
			logoutError,
		);
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(mocks.posthogReset).toHaveBeenCalledOnce();
		expect(clear).toHaveBeenCalledOnce();
		expect(mocks.routerReplace).toHaveBeenCalledWith("/login");

		harness.unmount();
	});
});

describe("launch with a stored session", () => {
	const offline = new TypeError("Network request failed");
	const savedTestUser = { ...testUser, handle: "test.user" } as UserDto;

	beforeEach(() => {
		vi.useFakeTimers();
		mocks.loadSessionToken.mockResolvedValue("test-session");
		mocks.getSessionToken.mockReturnValue("test-session");
		mocks.saveSessionToken.mockImplementation(async (token) => {
			mocks.getSessionToken.mockReturnValue(token);
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const advance = (ms: number) =>
		act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});

	it.each([
		["no connection", offline],
		["a 503", { statusCode: 503 }],
		["a 429", { statusCode: 429 }],
	])("keeps the session through %s and recovers by itself", async (_, error) => {
		mocks.authControllerMe.mockRejectedValue(error);
		const harness = await renderAuth();
		await advance(0);

		expect(harness.auth.sessionCheckFailed).toBe(true);
		// Not a guest: consumers keep waiting, and the widget keeps its handle.
		expect(harness.auth.isLoading).toBe(true);
		expect(mocks.setWidgetHandle).not.toHaveBeenCalled();
		expect(mocks.saveSessionToken).not.toHaveBeenCalled();

		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		await advance(16_000);
		expect(harness.auth.user).toEqual(testUser);
		expect(harness.auth.isLoading).toBe(false);
		expect(harness.auth.sessionCheckFailed).toBe(false);

		const calls = mocks.authControllerMe.mock.calls.length;
		await advance(120_000);
		expect(mocks.authControllerMe).toHaveBeenCalledTimes(calls);
		harness.unmount();
	});

	it("backs off while the API stays away", async () => {
		mocks.authControllerMe.mockRejectedValue(offline);
		const harness = await renderAuth();
		await advance(61_000);
		// At about 0, 1, 3, 7, 15, 30, 45 and 60 seconds.
		expect(mocks.authControllerMe).toHaveBeenCalledTimes(8);
		harness.unmount();
	});

	it("asks again at once when the app returns to the foreground", async () => {
		mocks.authControllerMe.mockRejectedValue(offline);
		const harness = await renderAuth();
		await advance(31_000);
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		await act(async () => {
			for (const listener of mocks.appStateListeners) listener("active");
			await vi.advanceTimersByTimeAsync(0);
		});
		await advance(1);
		expect(harness.auth.user).toEqual(testUser);
		expect(mocks.appStateListeners.size).toBe(0);
		harness.unmount();
	});

	it("gives a dead connection a time limit that grows", async () => {
		const signals: AbortSignal[] = [];
		mocks.authControllerMe.mockImplementation(
			({ signal }: { signal: AbortSignal }) => {
				signals.push(signal);
				return new Promise((_, reject) => {
					signal.addEventListener("abort", () => reject(offline));
				});
			},
		);
		const harness = await renderAuth();
		await advance(9_999);
		expect(harness.auth.sessionCheckFailed).toBe(false);
		await advance(1);
		expect(signals[0].aborted).toBe(true);
		await advance(1);
		expect(harness.auth.sessionCheckFailed).toBe(true);
		await advance(1_000 + 19_990);
		expect(signals[1].aborted).toBe(false);
		await advance(10);
		expect(signals[1].aborted).toBe(true);
		harness.unmount();
	});

	it("signs out on a 401 without asking again", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockImplementation(async () => {
			mocks.setOnUnauthorized.mock.calls.at(-1)?.[0]?.("test-session");
			throw { statusCode: 401 };
		});
		const harness = await renderAuth();
		await advance(60_000);
		expect(mocks.authControllerMe).toHaveBeenCalledOnce();
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(harness.auth.isAuthenticated).toBe(false);
		expect(harness.auth.isLoading).toBe(false);
		expect(mocks.setWidgetHandle).toHaveBeenLastCalledWith(null);
		expect(mocks.routerReplace).toHaveBeenCalledWith({
			pathname: "/login",
			params: { reason: "session_expired" },
		});
		harness.unmount();
	});

	it("starts with the saved user and swaps in the confirmed one", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		let answer!: (value: { data: UserDto }) => void;
		mocks.authControllerMe.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const harness = await renderAuth();
		expect(harness.auth.user).toEqual(savedTestUser);
		expect(harness.auth.isLoading).toBe(false);
		// Only the API's answer counts as a sign-in worth remembering.
		expect(mocks.rememberAccount).not.toHaveBeenCalled();
		expect(mocks.saveConfirmedUser).not.toHaveBeenCalled();
		expect(mocks.posthogIdentify).not.toHaveBeenCalled();

		const onboarding = { ...savedTestUser, needsOnboarding: true };
		answer({ data: onboarding });
		await advance(0);
		expect(harness.auth.user).toEqual(onboarding);
		expect(mocks.saveConfirmedUser).toHaveBeenCalledWith(
			"test-session",
			onboarding,
		);
		harness.unmount();
	});

	it("keeps the saved user while confirmation fails", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockRejectedValue(offline);
		const harness = await renderAuth();
		await advance(20_000);
		expect(harness.auth.user).toEqual(savedTestUser);
		expect(harness.auth.isLoading).toBe(false);
		expect(harness.auth.sessionCheckFailed).toBe(true);
		expect(mocks.setWidgetHandle).toHaveBeenLastCalledWith("test.user");
		harness.unmount();
	});

	it("does not let a slow restore undo a newer sign-in", async () => {
		let restore!: (user: UserDto) => void;
		mocks.loadSavedUser.mockReturnValue(
			new Promise((resolve) => {
				restore = resolve;
			}),
		);
		mocks.authControllerMe.mockResolvedValue({ data: nextUser });
		const harness = await renderAuth();
		await act(async () => {
			await harness.auth.completeSession("next-session");
		});
		mocks.authControllerMe.mockReturnValue(new Promise(() => {}));
		await act(async () => {
			restore(savedTestUser);
			await vi.advanceTimersByTimeAsync(1);
			void harness.queryClient.resetQueries({ queryKey: ["auth", "me"] });
			await vi.advanceTimersByTimeAsync(1);
		});
		expect(harness.auth.user).toBeNull();
		expect(harness.auth.isLoading).toBe(true);
		harness.unmount();
	});

	describe("a new sign-in while the old session is being restored", () => {
		const signIns = [
			[
				"completeSession",
				(auth: ReturnType<typeof useAuth>) =>
					auth.completeSession("next-session"),
			],
			[
				"register",
				(auth: ReturnType<typeof useAuth>) => auth.register({} as RegisterDto),
			],
			[
				"the Android handoff",
				(auth: ReturnType<typeof useAuth>) => auth.completeHandoff("code"),
			],
		] as const;
		let finishRestore: (user: UserDto) => void;
		let finishSave: () => void;
		let failSave: (error: Error) => void;
		let answers: { token: string; send: (user: UserDto) => void }[];

		beforeEach(() => {
			mocks.authControllerRegister.mockResolvedValue({
				data: { sessionId: "next-session" },
			});
			mocks.redeemHandoffCode.mockResolvedValue("next-session");
			mocks.loadSavedUser.mockReturnValue(
				new Promise((resolve) => {
					finishRestore = resolve;
				}),
			);
			mocks.saveSessionToken.mockImplementation(
				(token) =>
					new Promise<void>((resolve, reject) => {
						finishSave = () => {
							mocks.getSessionToken.mockReturnValue(token);
							resolve();
						};
						failSave = reject;
					}),
			);
			answers = [];
			mocks.authControllerMe.mockImplementation(
				() =>
					new Promise((resolve) => {
						answers.push({
							token: mocks.getSessionToken(),
							send: (data) => resolve({ data }),
						});
					}),
			);
		});

		it.each(
			signIns,
		)("%s never shows or saves the old account", async (_, signIn) => {
			const harness = await renderAuth();
			let done: Promise<unknown> | undefined;
			await act(async () => {
				done = signIn(harness.auth);
				await vi.advanceTimersByTimeAsync(1);
				// The restore ends while the new token is still being written.
				finishRestore(savedTestUser);
				await vi.advanceTimersByTimeAsync(1);
			});
			await act(async () => {
				finishSave();
				await vi.advanceTimersByTimeAsync(1);
			});
			await act(async () => {
				for (const { token, send } of answers)
					send(token === "next-session" ? nextUser : testUser);
				await vi.advanceTimersByTimeAsync(1);
				await done;
			});
			await advance(1);

			expect(answers.at(-1)?.token).toBe("next-session");
			expect(harness.auth.user).toEqual(nextUser);
			expect(mocks.saveConfirmedUser.mock.calls).toEqual([
				["next-session", nextUser],
			]);
			harness.unmount();
		});

		it.each([
			"the restore",
			"a sign-in",
		])("leaves the loading state when %s hangs and another sign-in succeeds", async (hanging) => {
			const harness = await renderAuth();
			if (hanging === "a sign-in") {
				await act(async () => {
					void harness.auth.completeSession("hanging-session");
					await vi.advanceTimersByTimeAsync(1);
					finishRestore(savedTestUser);
					await vi.advanceTimersByTimeAsync(1);
				});
			}
			await act(async () => {
				void harness.auth.completeSession("next-session");
				await vi.advanceTimersByTimeAsync(1);
				finishSave();
				await vi.advanceTimersByTimeAsync(1);
				answers.at(-1)?.send(nextUser);
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(harness.auth.user).toEqual(nextUser);
			expect(harness.auth.isLoading).toBe(false);
			harness.unmount();
		});

		it("still restores the old session when the new one cannot be stored", async () => {
			const harness = await renderAuth();
			await act(async () => {
				const done = harness.auth.completeSession("next-session");
				await vi.advanceTimersByTimeAsync(1);
				finishRestore(savedTestUser);
				failSave(new Error("disk full"));
				await expect(done).rejects.toThrow("disk full");
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(harness.auth.user).toEqual(savedTestUser);
			// Its own check goes on as if nothing happened.
			await act(async () => {
				answers.at(-1)?.send(testUser);
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(answers.map(({ token }) => token)).toEqual(["test-session"]);
			expect(harness.auth.user).toEqual(testUser);
			harness.unmount();
		});

		it("drops an answer that was requested with another session", async () => {
			mocks.loadSavedUser.mockResolvedValue(null);
			const harness = await renderAuth();
			await advance(1);
			await act(async () => {
				mocks.getSessionToken.mockReturnValue("next-session");
				answers[0].send(testUser);
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(harness.auth.user).toBeNull();
			expect(harness.auth.isLoading).toBe(true);
			expect(mocks.saveConfirmedUser).not.toHaveBeenCalled();

			// The retry asks for the session that is in use now.
			await advance(1_001);
			expect(answers[1].token).toBe("next-session");
			await act(async () => {
				answers[1].send(nextUser);
				await vi.advanceTimersByTimeAsync(1);
			});
			expect(harness.auth.user).toEqual(nextUser);
			harness.unmount();
		});
	});

	it("keeps a new session when an old retry goes out with its token", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockRejectedValueOnce(offline);
		const harness = await renderAuth();
		await advance(1);

		let finishSave!: () => void;
		mocks.saveSessionToken.mockImplementation((token) => {
			mocks.getSessionToken.mockReturnValue(token);
			if (!token) return Promise.resolve();
			return new Promise<void>((resolve) => {
				finishSave = resolve;
			});
		});
		mocks.authControllerMe.mockResolvedValue({ data: nextUser });
		let done: Promise<unknown> | undefined;
		await act(async () => {
			done = harness.auth.completeSession("next-session");
			await vi.advanceTimersByTimeAsync(1_001);
		});
		expect(mocks.authControllerMe).toHaveBeenCalledTimes(2);
		expect(mocks.saveSessionToken.mock.calls).toEqual([["next-session"]]);
		await act(async () => {
			finishSave();
			await done;
			await vi.advanceTimersByTimeAsync(1);
		});
		expect(mocks.saveSessionToken.mock.calls).toEqual([["next-session"]]);
		expect(mocks.routerReplace).not.toHaveBeenCalled();
		expect(harness.auth.user).toEqual(nextUser);
		harness.unmount();
	});

	it("never saves the old user for a session that is just being stored", async () => {
		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		const harness = await renderAuth();
		await advance(1);
		expect(mocks.saveConfirmedUser).toHaveBeenCalledOnce();

		mocks.getSessionToken.mockReturnValue("next-session");
		harness.queryClient.setQueryData(["auth", "me"], {
			...testUser,
			displayName: "Changed",
		});
		await advance(1);
		expect(harness.auth.user?.displayName).toBe("Changed");
		expect(mocks.saveConfirmedUser).toHaveBeenCalledOnce();
		harness.unmount();
	});

	it("signs out in bounded time when the server never answers", async () => {
		mocks.authControllerMe.mockRejectedValue(offline);
		mocks.authControllerLogout.mockImplementation(
			({ signal }: { signal?: AbortSignal }) =>
				new Promise((_, reject) => {
					signal?.addEventListener("abort", () => reject(offline));
				}),
		);
		vi.spyOn(console, "error").mockImplementationOnce(() => {});
		const harness = await renderAuth();
		await advance(1);
		await act(async () => {
			void harness.auth.signOut();
			await vi.advanceTimersByTimeAsync(5_001);
		});
		expect(mocks.authControllerLogout.mock.calls[0]?.[0].signal?.aborted).toBe(
			true,
		);
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(mocks.routerReplace).toHaveBeenCalledWith("/login");
		expect(harness.auth.sessionCheckFailed).toBe(false);
		harness.unmount();
	});

	it("reloads what the screens gave up on once the API answers again", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockRejectedValue(offline);
		const harness = await renderAuth();
		await advance(1);
		const load = (key: string, error: unknown) => {
			const queryFn = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(1);
			new QueryObserver(harness.queryClient, {
				queryKey: [key],
				queryFn,
				retry: false,
			}).subscribe(() => {});
			return queryFn;
		};
		const shelf = load("shelf", offline);
		const missing = load("missing", { statusCode: 404 });
		await advance(1);

		mocks.authControllerMe.mockResolvedValue({ data: testUser });
		await advance(16_000);
		expect(shelf).toHaveBeenCalledTimes(2);
		expect(missing).toHaveBeenCalledOnce();
		harness.unmount();
	});

	it("ends the session when the saved user is another account", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockResolvedValue({ data: nextUser });
		const harness = await renderAuth();
		await advance(0);
		expect(harness.auth.user).toBeNull();
		expect(mocks.saveSessionToken).toHaveBeenCalledWith(null);
		expect(mocks.saveConfirmedUser).not.toHaveBeenCalled();
		harness.unmount();
	});

	it("drops the saved user on sign-out and on an account switch", async () => {
		mocks.loadSavedUser.mockResolvedValue(savedTestUser);
		mocks.authControllerMe.mockRejectedValue(offline);
		const harness = await renderAuth();
		await act(async () => {
			await harness.auth.signOut();
		});
		expect(harness.auth.user).toBeNull();

		mocks.authControllerMe.mockResolvedValue({ data: nextUser });
		await act(async () => {
			await harness.auth.completeSession("next-session");
		});
		await advance(0);
		expect(harness.auth.user).toEqual(nextUser);
		harness.unmount();
	});
});
