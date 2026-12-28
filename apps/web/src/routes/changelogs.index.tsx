import { createFileRoute } from "@tanstack/react-router";
import { OpenChangelogs } from "#/components/changelogs/ChangelogsDialog";
import { getPageMeta } from "#/lib/media-meta";

export const Route = createFileRoute("/changelogs/")({
	head: ({ match }) => ({
		meta: getPageMeta(
			{
				title: "Changelogs | Opnshelf",
				description: "The latest Opnshelf improvements and how to use them.",
			},
			match.pathname,
		),
	}),
	component: () => <OpenChangelogs />,
});
