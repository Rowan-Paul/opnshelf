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
import { useAuth } from "@/lib/auth-context";

/** The most shows the API accepts in one progress request. */
export const SHOW_PROGRESS_BATCH_SIZE = 50;

export type ShowProgressQuery = {
	data: ShowProgressBatchResponseDto | undefined;
	isLoading: boolean;
	isError: boolean;
};

const ShowProgressScopeContext = createContext<ShowProgressQuery | null>(null);

function canonicalShowIds(showIds: ReadonlyArray<string | number>) {
	return [...new Set(showIds.map(String))].sort();
}

type ProgressBatchQuery = Pick<
	UseQueryResult<ShowProgressBatchResponseDto>,
	"data" | "isLoading" | "isError"
>;

/**
 * Defined once, outside the hook, so TanStack Query hands back the same object
 * until a batch changes. `ShowProgressScope` puts it in a context, where a new
 * object would re-render every card in the scope.
 */
function combineBatches(queries: ProgressBatchQuery[]): ShowProgressQuery {
	// A failed refresh keeps the progress already on screen, and a failed batch
	// keeps the others: its own shows have no item, which readers must not take
	// for "nothing watched".
	const isMissing = queries.every((query) => query.isError && !query.data);
	return {
		data:
			queries.length && !isMissing
				? { items: queries.flatMap((query) => query.data?.items ?? []) }
				: undefined,
		isLoading: queries.some((query) => query.isLoading),
		isError: queries.some((query) => query.isError),
	};
}

/** Fetches a known visible set; TanStack Query remains the only progress cache. */
export function useShowProgress(
	showIds: ReadonlyArray<string | number>,
): ShowProgressQuery {
	const { isAuthenticated, user } = useAuth();
	const viewerDid = isAuthenticated ? user?.did : undefined;
	const idsKey = canonicalShowIds(showIds).join(",");
	const ids = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
	const batches = useMemo(
		() =>
			Array.from(
				{ length: Math.ceil(ids.length / SHOW_PROGRESS_BATCH_SIZE) },
				(_, index) =>
					ids.slice(
						index * SHOW_PROGRESS_BATCH_SIZE,
						(index + 1) * SHOW_PROGRESS_BATCH_SIZE,
					),
			),
		[ids],
	);
	return useQueries({
		queries: batches.map((batch) => ({
			...showsControllerGetShowProgressOptions({ query: { showIds: batch } }),
			// Progress is viewer-scoped but the URL carries no DID, so two viewers
			// asking for the same shows would otherwise share one cache entry.
			// Hashing the viewer in separates them without disturbing the generated
			// key, which invalidation and the generated queryFn both read.
			queryKeyHashFn: (key: readonly unknown[]) => hashKey([...key, viewerDid]),
			enabled: Boolean(viewerDid),
			staleTime: 30_000,
		})),
		combine: combineBatches,
	});
}

/** Scopes a complete visible poster list to one owner-created batch. */
export function ShowProgressScope({
	showIds,
	children,
}: {
	showIds: ReadonlyArray<string | number>;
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
