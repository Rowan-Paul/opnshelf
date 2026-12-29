import {
	INTEGRATIONS,
	integrationCatchUpMessage,
	integrationKey,
} from "@opnshelf/api";
import { useIntegrationBanner } from "@opnshelf/api/integration-banner-react";
import { useQueries } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useAuth } from "#/lib/auth-context";

/** Site-wide strip for whichever Integration needs the User or is catching up. */
export function IntegrationSyncBanner() {
	const { isAuthenticated } = useAuth();
	// Shares each Integration's status cache, so Settings changes show up here at once.
	const statuses = useQueries({
		queries: INTEGRATIONS.map((integration) => ({
			queryKey: [...integrationKey(integration), "status"],
			queryFn: ({ signal }: { signal: AbortSignal }) =>
				integration.api.status(signal),
			enabled: isAuthenticated,
			refetchInterval: (query: {
				state: { data?: Awaited<ReturnType<typeof integration.api.status>> };
			}) =>
				query.state.data?.status === "active" ||
				integrationCatchUpMessage(query.state.data, integration.name)
					? 5000
					: (false as const),
		})),
	});
	const banner = useIntegrationBanner(isAuthenticated ? statuses : []);
	const { pathname } = useLocation();
	if (!banner) return null;
	const to = banner.review
		? "/integrations/$provider/attention"
		: "/integrations/$provider";
	// The review page itself already says how many items are left.
	if (
		banner.review &&
		pathname.replace(/\/$/, "") ===
			to.replace("$provider", banner.integration.id)
	)
		return null;
	const { message: syncMessage, error: syncError } = banner;
	return (
		<Link
			to={to}
			params={{ provider: banner.integration.id }}
			search={{}}
			className={`block border-b ${syncError ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" : "border-(--border) bg-(--background-subtle) text-(--foreground-muted)"}`}
		>
			<div className="container-app flex items-center gap-2 py-2 text-sm">
				{syncError ? (
					<AlertTriangle
						aria-hidden
						className="size-4 shrink-0 text-amber-600"
					/>
				) : (
					<Loader2
						aria-hidden
						className="size-4 shrink-0 motion-safe:animate-spin"
					/>
				)}
				<span className="min-w-0 flex-1">
					{syncMessage}.{" "}
					<span className="font-semibold underline underline-offset-4">
						{banner.review ? "Review" : "View details"}
					</span>
				</span>
			</div>
		</Link>
	);
}
