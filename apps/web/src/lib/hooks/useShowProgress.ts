import {
	type ShowProgressBatchResponseDto,
	showsControllerGetShowProgressOptions,
} from "@opnshelf/api";
import {
	hashKey,
	type UseQueryResult,
	useQueries,
} from "@tanstack/react-query";
import {
	createContext,
	createElement,
	type ReactNode,
	useContext,
	useMemo,
} from "react";
import { useAuth } from "#/lib/auth-context";

const MAX_BATCH_SIZE = 50;

export type ShowProgressQuery = {
	data: ShowProgressBatchResponseDto | undefined;
	isLoading: boolean;
	/** No answer yet, fetching or not. SSR never fetches, so `isLoading` is
	 * false there even though the data is still to come. */
	isPending: boolean;
	isError: boolean;
};

const ShowProgressScopeContext = createContext<ShowProgressQuery | null>(null);

function canonicalShowIds(showIds: Array<string | number>) {
	return [...new Set(showIds.map(String))].sort();
}

/** Splits canonical ids into requests the API accepts. */
function toRequests(ids: string[]) {
	return Array.from(
		{ length: Math.ceil(ids.length / MAX_BATCH_SIZE) },
		(_, index) =>
			ids.slice(index * MAX_BATCH_SIZE, (index + 1) * MAX_BATCH_SIZE),
	);
}

function progressQueryOptions(showIds: string[], viewerDid?: string) {
	return {
		...showsControllerGetShowProgressOptions({ query: { showIds } }),
		// Progress is viewer-scoped but the URL carries no DID, so two viewers
		// asking for the same shows would otherwise share one cache entry.
		// Hashing the viewer in separates them without disturbing the generated
		// key, which invalidation and the generated queryFn both read.
		queryKeyHashFn: (key: readonly unknown[]) => hashKey([...key, viewerDid]),
		enabled: Boolean(viewerDid),
		staleTime: 30_000,
	};
}

function mergeQueries(
	queries: UseQueryResult<ShowProgressBatchResponseDto>[],
): ShowProgressQuery {
	const isError = queries.some((query) => query.isError);
	return {
		data:
			queries.length && !isError
				? { items: queries.flatMap((query) => query.data?.items ?? []) }
				: undefined,
		isLoading: queries.some((query) => query.isLoading),
		isPending: queries.some((query) => query.isPending),
		isError,
	};
}

/**
 * Fetches the supplied visible shows in API-sized batches. QueryClient owns all
 * cached progress; the hook only composes its results for this render.
 */
export function useShowProgress(
	showIds: Array<string | number>,
): ShowProgressQuery {
	const { isAuthenticated, user } = useAuth();
	const viewerDid = isAuthenticated ? user?.did : undefined;
	const idsKey = canonicalShowIds(showIds).join(",");
	const ids = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
	const requests = useMemo(() => toRequests(ids), [ids]);
	const queries = useQueries({
		queries: requests.map((request) =>
			progressQueryOptions(request, viewerDid),
		),
	});

	return mergeQueries(queries);
}

/**
 * Like `useShowProgress`, for a page of cards that grows: one result per batch
 * of ids. A batch keeps its requests when a later one is added, and its result
 * keeps its identity until its own progress changes.
 */
export function useShowProgressBatches(batches: string[][]) {
	const { isAuthenticated, user } = useAuth();
	const viewerDid = isAuthenticated ? user?.did : undefined;
	const requests = batches.flatMap((showIds, batch) =>
		toRequests(canonicalShowIds(showIds)).map((ids) => ({ batch, ids })),
	);
	return useQueries({
		queries: requests.map(({ ids }) => progressQueryOptions(ids, viewerDid)),
		combine: (results) =>
			batches.map((_, batch) =>
				mergeQueries(
					results.filter((_, index) => requests[index]?.batch === batch),
				),
			),
	});
}

/** Gives the cards below it progress that their owner already fetched. */
export const ShowProgressProvider = ShowProgressScopeContext.Provider;

/**
 * Put this at a poster-list owner. Every card below it reads one owner-created
 * batch instead of registering its own request.
 */
export function ShowProgressScope({
	showIds,
	children,
}: {
	showIds: Array<string | number>;
	children: ReactNode;
}) {
	const progress = useShowProgress(showIds);
	return createElement(
		ShowProgressScopeContext.Provider,
		{ value: progress },
		children,
	);
}

/** Reads nearest list-owner progress, or makes the allowed one-show fallback. */
export function useShowProgressForShow(
	showId: string | number,
	enabled = true,
): ShowProgressQuery {
	const scope = useContext(ShowProgressScopeContext);
	const standalone = useShowProgress(scope || !enabled ? [] : [showId]);
	return enabled && scope ? scope : standalone;
}

export function findShowProgress(
	data: ShowProgressBatchResponseDto | undefined,
	showId: string | number,
) {
	return data?.items.find((item) => item.showId === String(showId));
}
