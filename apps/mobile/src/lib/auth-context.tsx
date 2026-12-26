import {
	authControllerLogout,
	authControllerMe,
	authControllerMeQueryKey,
	authControllerRegister,
	getHttpStatus,
	getLoginUrl,
	getSessionToken,
	isUnauthorizedError,
	type RegisterDto,
	setOnUnauthorized,
	type UserDto,
} from "@opnshelf/api";
import { nowMs } from "@opnshelf/api/time";
import {
	type QueryFunctionContext,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	cancelPendingSignIn,
	endSession,
	loadSessionToken,
	SessionSupersededError,
	saveSessionToken,
} from "@/lib/api";
import { AuthFlowError } from "@/lib/auth-error";
import {
	beginHandoff,
	clearHandoff,
	pendingRedemption,
	redeemHandoffCode,
} from "@/lib/auth-handoff";
import { NoPendingHandoffError } from "@/lib/handoff-error";
import { posthog } from "@/lib/posthog";
import { removeCurrentPushDevice } from "@/lib/push-notifications";
import {
	loadRecentAccounts,
	noteSignInMethod,
	rememberAccount,
} from "@/lib/recent-accounts";
import { loadSavedUser, saveConfirmedUser } from "@/lib/saved-user";
import {
	fetchWithDeadline,
	launchCheckRetryDelay,
	useRetryOnForeground,
} from "@/lib/session-check";
import { setWidgetHandle } from "../../modules/widget-bridge";

/** Where the PDS OAuth flow redirects back into the app. */
const AUTH_REDIRECT_URL = "opnshelf://auth/complete";

interface AuthContextType {
	/**
	 * The current user, or `null` when signed out. Right after launch this can be
	 * the saved user, until `me` confirms it.
	 */
	user: UserDto | null;
	/**
	 * True until the app knows who is signed in: during the session restore, and
	 * while a session exists whose user could not be loaded yet.
	 */
	isLoading: boolean;
	/** There is a session, but no attempt to load its user has succeeded yet. */
	sessionCheckFailed: boolean;
	/** Try to load the session's user again now instead of after the backoff. */
	retrySessionCheck: () => Promise<unknown>;
	/** Convenience flag derived from `user`. */
	isAuthenticated: boolean;
	/**
	 * Start the login OAuth flow. Optional handle pre-fills the PDS. Resolves
	 * true only when a session exists afterwards, like runAuthorizationUrl.
	 */
	login: (handle?: string) => Promise<boolean>;
	/** Continue an authorization request already created by the backend. */
	runAuthorizationUrl: (authorizationUrl: string) => Promise<boolean>;
	/**
	 * Whether a signed-in user's re-authorization in the in-app auth session (a
	 * permission change such as Private access) is in flight or just finished.
	 * The screen that started it is still underneath, so the `auth/complete`
	 * route returns to it instead of restarting navigation from the index gate.
	 * One-shot: reading it clears it.
	 */
	consumeReauthorization: () => boolean;
	/**
	 * Persist a session id returned by the OAuth flow and fetch the user. Used by
	 * the in-app auth session result and by the `auth/complete` deep-link route
	 * (Android sometimes delivers the redirect there instead of resolving the
	 * web auth session). Returns the fetched user so callers can route on it.
	 */
	completeSession: (sessionId: string) => Promise<UserDto | null>;
	/**
	 * Redeem a Mobile Handoff Code from the `auth/complete` redirect (ADR 0026)
	 * for its session, then complete like `completeSession`.
	 */
	completeHandoff: (code: string) => Promise<UserDto | null>;
	/**
	 * Create a native account on opnshelf's PDS (captcha + invite gated). On
	 * success the session is established but the account still needs email
	 * verification before it can write records — callers route to /verify-email.
	 */
	register: (input: RegisterDto) => Promise<void>;
	/** Explicit sign-out: clears the persisted token + query cache. */
	signOut: () => Promise<void>;
}

/**
 * How long to wait for a sign-in this path did not complete to land a session
 * somewhere else. Long enough for the auth/complete deep-link route to run its
 * exchange over a slow network, short enough that a real cancellation does not
 * feel stuck.
 */
const SETTLE_TIMEOUT_MS = 3000;
const SETTLE_POLL_MS = 150;
/** How long sign-out may wait for the server on a dead connection. */
const LOGOUT_TIMEOUT_MS = 5_000;

const AuthContext = createContext<AuthContextType | null>(null);

/** Best-effort timezone detection for the login/signup URLs. */
function detectTimezone(): string | undefined {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
	} catch {
		return undefined;
	}
}

export function AuthProvider({ children }: { children: ReactNode }) {
	const queryClient = useQueryClient();

	// Gate the `me` query on (a) the API client being ready with a restored
	// token and (b) a token actually existing. Without a token the request is
	// guaranteed to 401, so we skip it entirely.
	const [isInitialized, setIsInitialized] = useState(false);
	const [hasSessionToken, setHasSessionToken] = useState(false);
	// The saved user, with the session token it was saved for.
	const [saved, setSaved] = useState<{ token: string; user: UserDto } | null>(
		null,
	);
	const savedUser = saved?.user ?? null;
	// Counts sign-ins and sign-outs, so a slow restore never undoes a newer one.
	const sessionChanges = useRef(0);
	const replaceSession = useCallback((hasToken: boolean) => {
		sessionChanges.current += 1;
		setSaved(null);
		setHasSessionToken(hasToken);
		// The session is known now, whatever the restore is still waiting for.
		setIsInitialized(true);
	}, []);
	// Which session the confirmed user was requested with.
	const confirmedToken = useRef<string | null>(null);
	const fetchMe = useCallback(
		(context: QueryFunctionContext): Promise<UserDto | null> =>
			fetchWithDeadline(context, async (signal) => {
				const token = getSessionToken();
				const { data } = await authControllerMe({ signal, throwOnError: true });
				if (getSessionToken() !== token)
					throw new Error("The session changed while its user was loading");
				confirmedToken.current = token;
				return data ?? null;
			}),
		[],
	);
	const reauthorizing = useRef(false);
	// A current-token 401 held back during re-authorization, settled when it ends.
	const rejectedWhileReauthorizing = useRef<string | null>(null);
	// Set by a signed-in user's flow for the auth/complete route to claim. It
	// outlives the flow because Android can deliver its duplicate redirect after
	// the auth session settled; the next flow or a cleared session resets it.
	const reauthorizationReturn = useRef(false);

	// Use queryKey + a manual queryFn (rather than spreading the generated
	// `...authControllerMeOptions()`) to avoid a query-core type mismatch between
	// the workspace and the generated client.
	const {
		data: confirmedUser,
		error: userError,
		errorUpdateCount: userFailures,
		refetch: refetchUser,
	} = useQuery({
		queryKey: authControllerMeQueryKey(),
		queryFn: async (context) => {
			const me = await fetchMe(context);
			// A session belongs to one account. If the saved user is somebody else,
			// trust neither and ask for a new sign-in. An answer for another token
			// is a newer sign-in, not a mismatch.
			if (
				me &&
				saved?.token === confirmedToken.current &&
				me.did !== saved?.user.did
			) {
				expireSession();
				throw new Error("The saved user does not match the session");
			}
			return me;
		},
		staleTime: 5 * 60 * 1000,
		// Failures are retried by refetchInterval, which has no last attempt.
		retry: false,
		refetchInterval: launchCheckRetryDelay,
		enabled: isInitialized && hasSessionToken,
		refetchOnReconnect: false,
		refetchOnWindowFocus: false,
	});

	// Only a 401 or a missing token means signed out. Any other failure says
	// nothing about the session, so it never turns the user into a guest.
	const sessionRejected = isUnauthorizedError(userError);
	const user =
		confirmedUser === undefined && !sessionRejected ? savedUser : confirmedUser;
	const awaitingUser =
		hasSessionToken && confirmedUser === undefined && !sessionRejected;
	const sessionCheckFailed = awaitingUser && userFailures > 0;
	useRetryOnForeground(sessionCheckFailed, refetchUser);

	// Behind a saved user the screens start their own requests, and those give up
	// after a few attempts. Once the API answers again, load what is missing.
	const recovering = useRef(false);
	useEffect(() => {
		if (sessionCheckFailed) recovering.current = true;
		else if (recovering.current) {
			recovering.current = false;
			if (!confirmedUser) return;
			void queryClient.refetchQueries({
				type: "active",
				predicate: ({ state }) =>
					state.status === "error" &&
					(getHttpStatus(state.error) ?? 500) >= 500,
			});
		}
	}, [sessionCheckFailed, confirmedUser, queryClient]);

	// Restore the persisted token on mount and apply it to the API client.
	useEffect(() => {
		let isMounted = true;
		void loadRecentAccounts();

		const changesBefore = sessionChanges.current;
		const finish = (token: string | null, user: UserDto | null) => {
			if (!isMounted) return;
			if (sessionChanges.current === changesBefore) {
				setSaved(token && user ? { token, user } : null);
				setHasSessionToken(!!token);
			}
			setIsInitialized(true);
		};
		const restore = async () => {
			const token = await loadSessionToken();
			finish(token, token ? await loadSavedUser(token) : null);
		};
		void restore().catch(() => {
			console.error("Failed to restore the persisted session");
			finish(null, null);
		});

		return () => {
			isMounted = false;
		};
	}, []);

	const [, showNewAccount] = useState(0);
	const identifiedDid = useRef<string | null>(null);
	useEffect(() => {
		if (!confirmedUser?.did) return;
		if (identifiedDid.current && identifiedDid.current !== confirmedUser.did)
			posthog?.reset();
		identifiedDid.current = confirmedUser.did;
		posthog?.identify(confirmedUser.did);
	}, [confirmedUser?.did]);

	const resetIdentityCache = useCallback(async () => {
		await queryClient.cancelQueries();
		queryClient.clear();
	}, [queryClient]);

	// Leaves this session, whatever storage does. Resolves false when another
	// session has taken its place, which then stays untouched.
	const leaveSession = useCallback(
		async (token: string | null) => {
			if (!endSession(token)) return false;
			reauthorizationReturn.current = false;
			posthog?.reset();
			identifiedDid.current = null;
			await resetIdentityCache();
			if (getSessionToken()) return false;
			replaceSession(false);
			return true;
		},
		[replaceSession, resetIdentityCache],
	);

	// Centralized 401 handling: the API client invokes this on any 401. We clear
	// the session and route to login with a reason so the screen can explain it.
	// Guests have no session to expire — a stray 401 from an auth-only endpoint
	// must not bounce them to login, so bail when there's no token.
	// A permission change revokes the old session the moment its callback runs,
	// before the app has the new one. A 401 for that old token, or any 401 while
	// the re-authorization is still settling, is not an expired session.
	const expireSession = useCallback(() => {
		const token = getSessionToken();
		if (!token) return;
		void leaveSession(token).then((left) => {
			if (!left) return;
			router.replace({
				pathname: "/login",
				params: { reason: "session_expired" },
			});
		});
	}, [leaveSession]);

	useEffect(() => {
		setOnUnauthorized((requestToken) => {
			const token = getSessionToken();
			if (!token) return;
			if (requestToken && requestToken !== token) return;
			if (reauthorizing.current) {
				rejectedWhileReauthorizing.current = token;
				return;
			}
			expireSession();
		});
		return () => setOnUnauthorized(null);
	}, [expireSession]);

	// Replaces the session. The caches go after the token is stored, so nothing
	// requested under the previous session is left for the new one to join.
	const installSession = useCallback(
		async (token: string) => {
			await saveSessionToken(token);
			await resetIdentityCache();
			// Replaced or ended while the caches were cleared.
			if (getSessionToken() !== token) throw new SessionSupersededError();
			replaceSession(true);
			// Fetch the user immediately so callers can route on the result.
			const me = await queryClient.fetchQuery({
				queryKey: authControllerMeQueryKey(),
				queryFn: fetchMe,
				staleTime: 0,
			});
			// Without a render the provider keeps showing the account from the
			// cleared cache. A re-authorization keeps the account, and a render
			// there could reload the screen that started it.
			if (me && me.did !== identifiedDid.current) showNewAccount((n) => n + 1);
			return me;
		},
		[fetchMe, queryClient, replaceSession, resetIdentityCache],
	);

	// Persist a session id and fetch the user. Shared by the in-app auth session
	// result and the `auth/complete` deep-link route.
	const completeSession = useCallback(
		async (sessionId: string): Promise<UserDto | null> => {
			return installSession(sessionId);
		},
		[installSession],
	);

	// A handoff from redemption through installing its session, so a settling
	// re-authorization can wait for the new token rather than the code alone.
	const installingHandoff = useRef<Promise<unknown> | null>(null);
	const completeHandoff = useCallback(
		async (code: string): Promise<UserDto | null> => {
			const install = redeemHandoffCode(code).then(completeSession);
			installingHandoff.current = install;
			try {
				return await install;
			} finally {
				if (installingHandoff.current === install)
					installingHandoff.current = null;
			}
		},
		[completeSession],
	);

	/**
	 * Wait for a sign-in this path did not complete to settle somewhere else,
	 * and report whether it did.
	 *
	 * The browser closing is not the end of the story on Android: the redirect
	 * can reach the `auth/complete` deep-link route *as well as* resolving here,
	 * and that route completes the sign-in in parallel. Concluding "not signed
	 * in" the moment the browser closes reports a failure for a sign-in that is
	 * a few hundred milliseconds from succeeding - and clearing the handoff
	 * first takes the verifier that route is about to redeem with.
	 *
	 * Costs up to SETTLE_TIMEOUT_MS on a genuine cancellation, and returns the
	 * instant a session appears, so the path that matters stays fast.
	 */
	const settleElsewhere = useCallback(async (tokenBefore: string | null) => {
		// Join the other path if it is already exchanging, rather than racing a
		// clock it knows nothing about: a slow network can push that exchange past
		// the whole budget, and the user would be told sign-in failed while it was
		// still succeeding.
		const pending = pendingRedemption();
		if (pending) await pending.catch(() => undefined);

		const deadline = nowMs() + SETTLE_TIMEOUT_MS;
		while (nowMs() < deadline) {
			// A *different* token, not merely any token: a stale one survives a
			// failed `me` fetch, and treating that as success turns a cancelled
			// sign-in into a silent bounce back to the signed-out home screen.
			const token = await loadSessionToken();
			if (token && token !== tokenBefore) return true;
			await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
		}
		// Nobody completed it, so the handoff is genuinely spent.
		await clearHandoff();
		return false;
	}, []);

	/**
	 * Run the OAuth web flow and persist the returned session token.
	 *
	 * Returns true only when a session exists afterwards, whichever path
	 * produced it. Callers render failure on false, so a false that merely
	 * means "not completed *here*" becomes a wrong error message - which is
	 * what it did on Android, at three separate call sites.
	 */
	const finishAuthFlow = useCallback(
		async (authUrl: string, tokenBefore: string | null) => {
			const result = await WebBrowser.openAuthSessionAsync(
				authUrl,
				AUTH_REDIRECT_URL,
			);
			if (result.type !== "success") {
				return settleElsewhere(tokenBefore);
			}
			const url = new URL(result.url);
			const error = url.searchParams.get("error");
			if (error) {
				await clearHandoff();
				// Typed so callers can tell the user what actually went wrong
				// instead of falling back to "couldn't sign in".
				throw new AuthFlowError(error);
			}
			const code = url.searchParams.get("code");
			if (code) {
				try {
					await completeHandoff(code);
				} catch (error) {
					if (!(error instanceof NoPendingHandoffError)) throw error;
					// Something else took the verifier, or there never was one. Both
					// look identical from here, so wait and see whether a session
					// lands rather than guessing.
					return settleElsewhere(tokenBefore);
				}
				return true;
			}
			// Legacy handoff: a backend that predates the handoff code still sends
			// the session id itself. Remove once every deployment mints codes.
			const session = url.searchParams.get("session");
			if (!session) {
				await clearHandoff();
				throw new Error("No session returned from auth flow");
			}
			await clearHandoff();
			await completeSession(session);
			return true;
		},
		[completeHandoff, completeSession, settleElsewhere],
	);

	const runAuthFlow = useCallback(
		async (authUrl: string) => {
			// Snapshot first: settling compares against this rather than asking
			// whether any token exists.
			const tokenBefore = await loadSessionToken();
			reauthorizing.current = tokenBefore !== null;
			reauthorizationReturn.current = tokenBefore !== null;
			rejectedWhileReauthorizing.current = null;
			try {
				return await finishAuthFlow(authUrl, tokenBefore);
			} finally {
				// A deep-link handoff that began while settling may still be
				// installing the new session; let it land before judging the old one.
				await installingHandoff.current?.catch(() => undefined);
				reauthorizing.current = false;
				// Cancelled or failed without replacing the token that was rejected:
				// that session really is gone.
				const rejected = rejectedWhileReauthorizing.current;
				rejectedWhileReauthorizing.current = null;
				if (rejected && rejected === getSessionToken()) expireSession();
			}
		},
		[finishAuthFlow, expireSession],
	);

	const consumeReauthorization = useCallback(() => {
		const pending = reauthorizationReturn.current;
		reauthorizationReturn.current = false;
		return pending;
	}, []);

	const login = useCallback(
		async (handle?: string) => {
			noteSignInMethod("handle");
			const codeChallenge = await beginHandoff();
			const loginUrl = getLoginUrl(
				handle?.trim() || undefined,
				detectTimezone(),
				"mobile",
				codeChallenge ?? undefined,
			);
			return runAuthFlow(loginUrl);
		},
		[runAuthFlow],
	);

	const register = useCallback(
		async (input: RegisterDto) => {
			const { data } = await authControllerRegister({
				body: input,
				throwOnError: true,
			});
			if (!data?.sessionId) {
				throw new Error("No session returned from register");
			}
			noteSignInMethod("handle");
			// Native apps can't use the httpOnly cookie the backend also sets, so we
			// persist the opaque session id from the body and drive the API client
			// off it (same Bearer-token path as the OAuth flow).
			await installSession(data.sessionId);
		},
		[installSession],
	);

	const performSignOut = useCallback(
		async (token: string | null) => {
			cancelPendingSignIn();
			try {
				await Promise.race([
					removeCurrentPushDevice(),
					new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
				]);
			} catch (error) {
				console.error("Failed to unregister push device", error);
			}
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), LOGOUT_TIMEOUT_MS);
			try {
				await authControllerLogout({
					// Another account may have signed in by now; revoke only this session.
					headers: token ? { Authorization: `Bearer ${token}` } : undefined,
					signal: controller.signal,
					throwOnError: true,
				});
			} catch (error) {
				// Best-effort revocation: an already-invalid session is effectively
				// revoked, and a network/5xx failure must not trap an offline user in a
				// signed-in state — the server session expires by TTL regardless.
				if (!isUnauthorizedError(error)) {
					console.error("Failed to revoke the server session", error);
				}
			} finally {
				clearTimeout(timer);
			}
			if (await leaveSession(token)) router.replace("/login");
		},
		[leaveSession],
	);

	// The wide Settings layout shows two Sign out rows, so a second call can
	// arrive while the first is pending. It joins that one instead of repeating
	// the logout request, cache reset and navigation.
	const pendingSignOut = useRef<{
		token: string | null;
		done: Promise<void>;
	} | null>(null);
	const signOut = useCallback(() => {
		const token = getSessionToken();
		if (pendingSignOut.current?.token === token)
			return pendingSignOut.current.done;
		const current = {
			token,
			done: performSignOut(token).finally(() => {
				if (pendingSignOut.current === current) pendingSignOut.current = null;
			}),
		};
		pendingSignOut.current = current;
		return current.done;
	}, [performSignOut]);

	// Loading until the token is restored. If a token exists, also wait until
	// there is a user to show, saved or confirmed.
	const isLoading = !isInitialized || (awaitingUser && !savedUser);

	// Point the Home-Screen Widget at the signed-in user once auth settles.
	// `user` flips to null on sign-out, session expiry, and account switch,
	// which clears the widget back to its sign-in placeholder. Gated on
	// isLoading so a cold start doesn't briefly wipe the stored handle before
	// the restored session resolves.
	useEffect(() => {
		if (isLoading) return;
		setWidgetHandle(user?.handle ?? null);
	}, [isLoading, user?.handle]);

	useEffect(() => {
		if (!confirmedUser) return;
		// Offer this account on the login screen once its session ends, including
		// after an explicit sign-out; the screen lets the user remove it.
		void rememberAccount(confirmedUser);
		const token = getSessionToken();
		if (token && token === confirmedToken.current)
			void saveConfirmedUser(token, confirmedUser);
		// The placeholder has done its work. Left in state, clearing it during a
		// later re-authorization would re-render the tabs away.
		setSaved(null);
	}, [confirmedUser]);

	const value: AuthContextType = {
		user: user ?? null,
		isLoading,
		sessionCheckFailed,
		retrySessionCheck: refetchUser,
		isAuthenticated: !!user,
		login,
		completeSession,
		completeHandoff,
		runAuthorizationUrl: runAuthFlow,
		consumeReauthorization,
		register,
		signOut,
	};

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
	const context = useContext(AuthContext);
	if (!context) {
		throw new Error("useAuth must be used within an AuthProvider");
	}
	return context;
}
