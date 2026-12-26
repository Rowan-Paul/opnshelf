import { findIntegration } from "@opnshelf/api";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { IntegrationSyncManager } from "#/components/integrations/IntegrationSyncManager";
import { ssrAuthOptions } from "#/lib/api";
import { currentUserQueryOptions, fetchCurrentUser } from "#/lib/auth-query";

export const Route = createFileRoute("/integrations/$provider_/attention")({
	// Only the browser receives the API's host-only session cookie.
	ssr: false,
	validateSearch: (search: Record<string, unknown>): { view?: "ignored" } => ({
		view: search.view === "ignored" ? "ignored" : undefined,
	}),
	beforeLoad: async ({ context, params }) => {
		const integration = findIntegration(params.provider);
		if (!integration) throw notFound();
		const user = await fetchCurrentUser(context.queryClient, {
			...currentUserQueryOptions(ssrAuthOptions()),
			// Recheck the signed-out placeholder hydrated from the root's SSR.
			staleTime: 0,
		});
		if (!user)
			throw redirect({
				to: "/login",
				search: { message: `Please log in to manage ${integration.name} Sync` },
			});
	},
	head: () => ({ meta: [{ title: "Review sync items | Opnshelf" }] }),
	component: AttentionPage,
});
function AttentionPage() {
	const { provider } = Route.useParams();
	const { view } = Route.useSearch();
	const integration = findIntegration(provider);
	if (!integration) return null;
	return (
		<div className="container-app py-6 sm:py-8">
			<IntegrationSyncManager
				key={integration.id}
				integration={integration}
				issuesOnly
				showIgnored={view === "ignored"}
			/>
		</div>
	);
}
