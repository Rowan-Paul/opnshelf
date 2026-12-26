import { retryTransientFailures } from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { createReportingMutationCache } from "#/lib/report-mutation-failure";
import { retryUnansweredOnce, SSR_RETRY_DELAY_MS } from "#/lib/ssr-outage";

const retryPolicy = createIsomorphicFn()
	.server(() => ({
		retry: retryUnansweredOnce,
		retryDelay: SSR_RETRY_DELAY_MS,
	}))
	.client(() => ({ retry: retryTransientFailures }));

export function getContext() {
	const queryClient = new QueryClient({
		mutationCache: createReportingMutationCache(),
		defaultOptions: {
			queries: {
				// With the default of 0, every query a loader fetched during SSR is
				// stale on arrival, so the browser fetched it again the moment the
				// page hydrated. Matches Mobile's query-client.ts.
				staleTime: 60 * 1000,
				...retryPolicy(),
			},
		},
	});

	return {
		queryClient,
	};
}
export default function TanstackQueryProvider() {}
