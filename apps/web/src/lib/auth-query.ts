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

const lastUser = new WeakMap<QueryClient, string>();

/**
 * Another tab can sign out or sign in as someone else, and most query keys do
 * not name the User. This runs before the session check answers, so this tab
 * never shows the previous User's data after that. `did` is null when nobody is
 * signed in; a check that failed says nothing and must not get here.
 */
function dropPreviousUsersData(
	queryClient: QueryClient,
	sessionKey: QueryKey,
	did: string | null,
) {
	const previous =
		lastUser.get(queryClient) ??
		queryClient.getQueryData<{ did: string } | null>(sessionKey)?.did;
	if (did) lastUser.set(queryClient, did);
	else lastUser.delete(queryClient);
	if (!previous || previous === did) return;
	const sessionHash = hashKey(sessionKey);
	queryClient.getMutationCache().clear();
	void queryClient.resetQueries({
		predicate: (query) => query.queryHash !== sessionHash,
	});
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
				dropPreviousUsersData(
					context.client,
					generated.queryKey,
					data?.did ?? null,
				);
				return data ?? null;
			} catch (error) {
				// Cache signed-out state too; public navigation must not retry 401s.
				if (isUnauthorizedError(error)) {
					dropPreviousUsersData(context.client, generated.queryKey, null);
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
