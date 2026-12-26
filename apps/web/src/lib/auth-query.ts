import {
	authControllerMe,
	authControllerMeOptions,
	isUnauthorizedError,
} from "@opnshelf/api";
import {
	hashKey,
	type QueryClient,
	type QueryKey,
	QueryObserver,
} from "@tanstack/react-query";

export async function fetchCurrentUser(
	queryClient: QueryClient,
	options = currentUserQueryOptions(),
) {
	// A suspended route can disconnect AuthProvider while its guard still
	// awaits this shared query. Keep an observer until that caller is done so
	// unmount cancellation cannot reject the guard. Explicit cancellation and
	// the session deadline still apply; no extra request is started here.
	const observer = new QueryObserver(queryClient, {
		...options,
		enabled: false,
	});
	const unsubscribe = observer.subscribe(() => {});
	try {
		return await queryClient.fetchQuery(options);
	} finally {
		unsubscribe();
	}
}

/** The last User this page's own session checks found, per page load. */
const lastUser = new WeakMap<QueryClient, string>();

/**
 * Another tab can sign out or sign in as someone else, and most query keys do
 * not name the User. This runs before the session check answers, so this tab
 * never shows the previous User's data after that. `did` is null when nobody is
 * signed in; a check that failed says nothing and must not get here.
 *
 * Open dialogs and writes that are still running hold the previous User's data
 * too, so for a different User the page starts over. A new page has no last
 * User, so it cannot reload again.
 */
function leavePreviousUser(
	queryClient: QueryClient,
	sessionKey: QueryKey,
	did: string | null,
) {
	const shown = queryClient.getQueryData<{ did: string } | null>(
		sessionKey,
	)?.did;
	if (shown && shown !== did) {
		const sessionHash = hashKey(sessionKey);
		queryClient.getMutationCache().clear();
		void queryClient.resetQueries({
			predicate: (query) => query.queryHash !== sessionHash,
		});
	}
	if (!did) return;
	const previous = lastUser.get(queryClient);
	lastUser.set(queryClient, did);
	if (previous && previous !== did) window.location.reload();
}

/** Longest the session check may hang before it counts as unavailable. */
export const SESSION_CHECK_DEADLINE_MS = 10_000;

/** One freshness policy for route guards and the mounted auth provider. */
export function currentUserQueryOptions(
	options?: Parameters<typeof authControllerMeOptions>[0],
) {
	const generated = authControllerMeOptions(options);
	return {
		queryKey: generated.queryKey,
		queryFn: async (
			context: Parameters<NonNullable<typeof generated.queryFn>>[0],
		) => {
			// The auth provider stays pending until this settles, so a request
			// that never answers must still fail. Keep React Query's own
			// cancellation working alongside the deadline.
			const deadline = new AbortController();
			const timer = setTimeout(
				() =>
					deadline.abort(
						new DOMException("Session check timed out", "TimeoutError"),
					),
				SESSION_CHECK_DEADLINE_MS,
			);
			try {
				const { data } = await authControllerMe({
					...options,
					signal: AbortSignal.any([context.signal, deadline.signal]),
					throwOnError: true,
				});
				leavePreviousUser(
					context.client,
					generated.queryKey,
					data?.did ?? null,
				);
				return data ?? null;
			} catch (error) {
				// Cache signed-out state too; public navigation must not retry 401s.
				if (isUnauthorizedError(error)) {
					leavePreviousUser(context.client, generated.queryKey, null);
					return null;
				}
				throw error;
			} finally {
				clearTimeout(timer);
			}
		},
		staleTime: 5 * 60 * 1000,
		retry: false as const,
	};
}
