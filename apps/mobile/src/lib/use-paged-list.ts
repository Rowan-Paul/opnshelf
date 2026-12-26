import {
	getHttpStatus,
	type ListWithItemsDto,
	retryTransientFailures,
} from "@opnshelf/api";
import {
	type InfiniteData,
	type QueryFunction,
	type QueryKey,
	type UseInfiniteQueryResult,
	useQuery,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

export const LIST_PAGE_SIZE = 30;

/**
 * One page left: fetching it is one request too, and a smaller one. From about
 * 75 items the full read finds the average item sooner even on slow 3G, and it
 * always finishes sooner. An item on the very next page does arrive later
 * there (300 items: 6.4 s instead of 2.5 s).
 */
const MAX_PAGES_TO_FINISH = 1;

/**
 * The view of a List both list screens read. Scrolling adds one page at a time
 * (ADR 0033). Search and Reorder need every item, so `loadAll` reads the whole
 * List in one request; paging there cost one request per 30 items, each of
 * which makes the server read the whole List for `watchedCount`.
 *
 * Once read, the whole List is what the screen shows until it closes, so
 * leaving search does not take away rows or move the scroll position.
 */
export function usePagedList<Key extends QueryKey>(
	paged: UseInfiniteQueryResult<InfiniteData<ListWithItemsDto>>,
	wholeOptions: {
		queryKey: Key;
		queryFn?: QueryFunction<ListWithItemsDto, Key>;
	},
	loadAll: boolean,
) {
	const { fetchNextPage, isFetchingNextPage } = paged;
	const pages = paged.data?.pages;
	const lastPage = pages?.at(-1);
	const pagesLeft = lastPage?.hasNextPage
		? lastPage.totalPages - lastPage.page
		: 0;

	const wholeQuery = useQuery<
		ListWithItemsDto | null,
		Error,
		ListWithItemsDto | null,
		Key
	>({
		queryKey: wholeOptions.queryKey,
		queryFn: wholeOptions.queryFn as QueryFunction<
			ListWithItemsDto | null,
			Key
		>,
		// Stays on once started, also when the search is cleared halfway: an
		// invalidation only reaches enabled queries.
		enabled: (query) =>
			!!query.state.data ||
			query.state.fetchStatus !== "idle" ||
			(loadAll && pagesLeft > MAX_PAGES_TO_FINISH),
		// React Query restarts an in-flight read on invalidation only when the
		// query holds data. Without this null, a change saved during the first
		// read would be missing from its result.
		initialData: null,
		initialDataUpdatedAt: 0,
		// A large List should not stay in memory after its screen closes.
		gcTime: 0,
		// One retry, then the pages take over: they resume where they stopped.
		retry: (failureCount, error) =>
			failureCount < 1 && retryTransientFailures(failureCount, error),
	});
	const whole = wholeQuery.data;
	const wholeFailed =
		!whole && wholeQuery.isError && wholeQuery.fetchStatus === "idle";

	const allLoaded = !!whole || (!!pages && pagesLeft === 0);
	const finishByPage =
		loadAll &&
		!allLoaded &&
		(wholeFailed
			? retryTransientFailures(0, wholeQuery.error)
			: pagesLeft > 0 && pagesLeft <= MAX_PAGES_TO_FINISH);
	const pageFailed = paged.isError && !paged.isFetching;
	const loadAllFailed =
		loadAll && !allLoaded && (finishByPage ? pageFailed : wholeFailed);

	// A failed page stops here until Retry, so an error cannot loop the request.
	const fetchRest = finishByPage && !paged.isFetching && !paged.isError;
	// Keyed on the page reached: a fast answer can land without a render in
	// between, so `fetchRest` alone may never change.
	const nextPage = fetchRest ? (lastPage?.page ?? 0) + 1 : null;
	useEffect(() => {
		if (nextPage) void fetchNextPage();
	}, [nextPage, fetchNextPage]);

	const items = useMemo(
		() => whole?.items ?? pages?.flatMap((page) => page.items) ?? [],
		[whole, pages],
	);

	return {
		list: pages?.[0],
		items,
		isLoading: paged.isLoading,
		isError: paged.isError || loadAllFailed || (!!whole && wholeQuery.isError),
		// A dead slug is worth saying out loud: "this list is gone" is a
		// different instruction to the reader than "try again".
		isNotFound: getHttpStatus(paged.error) === 404,
		isFetching: paged.isFetching || wholeQuery.isFetching,
		isFetchingNextPage,
		allLoaded,
		isLoadingAll: loadAll && !allLoaded && !loadAllFailed,
		loadAllFailed,
		/** For `onEndReached`; does nothing while the rest is already loading. */
		loadNextPage: () => {
			if (!loadAll && !whole && paged.hasNextPage && !isFetchingNextPage)
				void fetchNextPage();
		},
		refetch: () => {
			void paged.refetch();
			if (whole || wholeQuery.isError) void wholeQuery.refetch();
		},
	};
}
