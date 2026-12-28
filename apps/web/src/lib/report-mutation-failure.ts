import { describeMutationFailure } from "@opnshelf/api";
import { MutationCache } from "@tanstack/react-query";
import { isPostHogEnabled, posthog } from "#/integrations/posthog/provider";
import { watchDeleteFailureId } from "./watch-delete-correlation";

/**
 * MutationCache for the app's QueryClient. Every failed mutation becomes one
 * PostHog exception event, so "handled" failures that only surface as a toast
 * still show up in error tracking. See `describeMutationFailure` for what is
 * and is not sent.
 */
export function createReportingMutationCache(): MutationCache {
	const cache = new MutationCache({
		onError: (error, _variables, _onMutateResult, mutation) => {
			if (!isPostHogEnabled) return;
			// Signing out clears the cache, and failures from before it would be
			// reported under whoever uses the app next.
			if (!cache.getAll().some((running) => running === mutation)) return;
			const report = describeMutationFailure(
				error,
				mutation.options.mutationKey,
				{
					pathname:
						typeof window === "undefined" ? null : window.location.pathname,
					release: import.meta.env.VITE_RELEASE_SHA,
				},
			);
			if (!report) return;
			const id = watchDeleteFailureId(error);
			posthog.captureException(report.error, {
				...report.properties,
				...(id ? { client_request_id: id } : {}),
			});
		},
	});
	return cache;
}
