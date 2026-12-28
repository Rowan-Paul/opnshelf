import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("/api/release-notes")({
	server: {
		handlers: {
			GET: async () => {
				const { publishedChangelogs } = await import("#/lib/changelogs.server");
				return Response.json(publishedChangelogs(), {
					headers: {
						"Cache-Control": "no-store",
						"Access-Control-Allow-Origin": "*",
					},
				});
			},
		},
	},
});
