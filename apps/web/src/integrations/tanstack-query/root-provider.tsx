import { retryTransientFailures } from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { createReportingMutationCache } from "#/lib/report-mutation-failure";

const retry = createIsomorphicFn()
	// The API client retries once by itself during a server render, within the
	// call's time limit (`installApiDeadline`). The visitor sees nothing until the
	// render is done, so there is no time for more.
	.server((): false => false)
	.client(() => retryTransientFailures);

export function getContext() {
	const queryClient = new QueryClient({
		mutationCache: createReportingMutationCache(),
		defaultOptions: {
			queries: {
				// With the default of 0, every query a loader fetched during SSR is
				// stale on arrival, so the browser fetched it again the moment the
				// page hydrated. Matches Mobile's query-client.ts.
				staleTime: 60 * 1000,
				retry: retry(),
			},
		},
	});

	return {
		queryClient,
	};
}
export default function TanstackQueryProvider() {}
