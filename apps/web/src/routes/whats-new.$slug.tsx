import { createFileRoute, redirect } from "@tanstack/react-router";

/** Published Bluesky announcements link here. */
export const Route = createFileRoute("/whats-new/$slug")({
	beforeLoad: ({ params }) => {
		throw redirect({
			to: "/changelogs/$slug",
			params,
			replace: true,
			statusCode: 301,
		});
	},
});
