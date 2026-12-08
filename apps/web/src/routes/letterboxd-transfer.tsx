import { createFileRoute, redirect } from "@tanstack/react-router";
import { LetterboxdTransfer } from "#/components/letterboxd/LetterboxdTransfer";
import { ssrAuthOptions } from "#/lib/api";
import { currentUserQueryOptions, fetchCurrentUser } from "#/lib/auth-query";

export const Route = createFileRoute("/letterboxd-transfer")({
	// Only the browser receives the API's host-only session cookie.
	ssr: false,
	beforeLoad: async ({ context }) => {
		const user = await fetchCurrentUser(context.queryClient, {
			...currentUserQueryOptions(ssrAuthOptions()),
			// Recheck the signed-out placeholder hydrated from the root's SSR.
			staleTime: 0,
		});
		if (!user)
			throw redirect({
				to: "/login",
				search: { message: "Please log in to transfer from Letterboxd" },
			});
	},
	head: () => ({ meta: [{ title: "Letterboxd transfer | Opnshelf" }] }),
	component: () => (
		<div className="container-app py-6 sm:py-8">
			<LetterboxdTransfer />
		</div>
	),
});
