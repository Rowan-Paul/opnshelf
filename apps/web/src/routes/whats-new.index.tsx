import { createFileRoute, redirect } from "@tanstack/react-router";

/** The Changelogs' former URL. */
export const Route = createFileRoute("/whats-new/")({
	beforeLoad: () => {
		throw redirect({ to: "/changelogs", replace: true, statusCode: 301 });
	},
});
