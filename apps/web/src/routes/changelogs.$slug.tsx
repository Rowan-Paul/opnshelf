import { createFileRoute, notFound } from "@tanstack/react-router";
import { OpenChangelogs } from "#/components/changelogs/ChangelogsDialog";
import { changelogsOptions } from "#/lib/changelogs-query";
import { getPageMeta, getSharingImageUrl } from "#/lib/media-meta";
export const Route = createFileRoute("/changelogs/$slug")({
	loader: async ({ context, params }) => {
		const notes = await context.queryClient.ensureQueryData(
			changelogsOptions(),
		);
		const entry = notes.find((note) => note.slug === params.slug);
		if (!entry) throw notFound();
		return entry;
	},
	head: ({ loaderData, match }) => ({
		meta: getPageMeta(
			{
				title: `${loaderData?.title ?? "Changelogs"} | Opnshelf`,
				description: loaderData?.summary ?? "Opnshelf Changelogs",
				imageUrl: loaderData
					? getSharingImageUrl({ release: loaderData.slug })
					: undefined,
			},
			match.pathname,
		),
	}),
	notFoundComponent: Changelog,
	errorComponent: Changelog,
	component: Changelog,
});
function Changelog() {
	const { slug } = Route.useParams();
	return <OpenChangelogs slug={slug} />;
}
