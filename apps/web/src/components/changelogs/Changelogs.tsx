import {
	type Changelog,
	changelogDate,
	RELEASE_PLATFORM_NAMES,
	RELEASE_PLATFORMS,
	releaseAvailabilityLabel,
} from "@opnshelf/api";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useChangelogsLink } from "#/components/changelogs/ChangelogsDialog";
import { MarkdownContent } from "#/components/MarkdownContent";
import { useChangelogs } from "#/lib/use-changelogs";

export function ReleaseAvailability({ entry }: { entry: Changelog }) {
	return (
		<dl className="flex flex-wrap gap-x-6 gap-y-3 rounded-xl border border-(--border) bg-(--background-subtle) p-4 text-xs">
			{RELEASE_PLATFORMS.map((platform) => (
				<div key={platform} className="space-y-1">
					<dt className="font-semibold">{RELEASE_PLATFORM_NAMES[platform]}</dt>
					<dd className="text-(--foreground-muted)">
						{releaseAvailabilityLabel(entry.platforms[platform])}
					</dd>
				</div>
			))}
		</dl>
	);
}
function ChangelogsSkeleton() {
	return (
		<section className="space-y-8" aria-label="Loading changelogs">
			{[0, 1, 2].map((i) => (
				<div key={i} className="space-y-4 motion-safe:animate-pulse">
					<div className="h-3 w-28 rounded bg-(--background-subtle)" />
					<div className="h-6 w-3/4 rounded bg-(--background-subtle)" />
					<div className="h-4 w-full rounded bg-(--background-subtle)" />
					<div className="h-4 w-2/3 rounded bg-(--background-subtle)" />
				</div>
			))}
		</section>
	);
}
export function ChangelogsContent({ slug }: { slug?: string }) {
	const openNotes = useChangelogsLink();
	const notes = useChangelogs({ history: !slug, slug });
	if (!notes.data && notes.isPending) return <ChangelogsSkeleton />;
	const entry = notes.data?.find((item) => item.slug === slug);
	return (
		<div>
			{slug && (
				<Link
					to="/changelogs"
					onClick={(event) => openNotes(event)}
					className="mb-6 inline-flex items-center gap-2 text-(--foreground-muted) text-sm hover:text-(--foreground)"
				>
					<ArrowLeft className="size-4" />
					All changelogs
				</Link>
			)}
			{slug && (
				<header className="mb-6 space-y-3">
					<h1 className="text-display-3">
						{entry?.title ??
							(notes.data ? "Changelog not found" : "Changelogs")}
					</h1>
					{entry && (
						<time
							className="block text-(--foreground-muted) text-sm"
							dateTime={entry.publishedAt}
						>
							{changelogDate(entry.publishedAt)}
						</time>
					)}
				</header>
			)}
			{notes.isError && (
				<div
					role="alert"
					className="mb-6 rounded-xl border border-(--border) p-4 text-sm"
				>
					<p>
						{notes.data
							? "Couldn’t refresh changelogs. Showing the last loaded version."
							: "Couldn’t load changelogs."}
					</p>
					<button
						type="button"
						className="mt-2 text-(--accent-text) underline"
						onClick={() => void notes.refetch()}
					>
						Try again
					</button>
				</div>
			)}
			{notes.markError && (
				<p role="alert" className="mb-4 text-sm">
					Couldn’t save your read status.{" "}
					<button
						type="button"
						onClick={notes.retryMark}
						className="text-(--accent-text) underline"
					>
						Try again
					</button>
				</p>
			)}
			{slug ? (
				entry ? (
					<article className="space-y-6">
						<ReleaseAvailability entry={entry} />
						<div className="[&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-xl">
							<MarkdownContent markdown={entry.markdown} />
						</div>
					</article>
				) : (
					notes.data && (
						<p className="text-(--foreground-muted)">
							This changelog isn’t available. Browse the history for published
							updates.
						</p>
					)
				)
			) : (
				<>
					{notes.data?.length === 0 && (
						<div className="rounded-xl border border-(--border) p-6">
							<h2 className="font-display font-semibold text-lg">
								The next chapter starts here
							</h2>
							<p className="mt-2 text-(--foreground-muted) text-sm">
								Our next changelogs will appear here. Check back for the latest
								improvements.
							</p>
						</div>
					)}
					<div className="divide-y divide-(--border)">
						{notes.data?.map((note) => (
							<article
								key={note.slug}
								className="space-y-2 py-5 first:pt-0 last:pb-0"
							>
								<time
									className="text-(--foreground-muted) text-xs"
									dateTime={note.publishedAt}
								>
									{changelogDate(note.publishedAt)}
								</time>
								<h2 className="font-display font-semibold text-lg">
									<Link
										to="/changelogs/$slug"
										params={{ slug: note.slug }}
										onClick={(event) => openNotes(event, note.slug)}
										className="group flex items-center justify-between gap-3 hover:text-(--accent-text)"
									>
										{note.title}
										<ChevronRight className="size-5 shrink-0 text-(--foreground-muted)" />
									</Link>
								</h2>
								<p className="text-(--foreground-muted) leading-relaxed">
									{note.summary}
								</p>
							</article>
						))}
					</div>
				</>
			)}
		</div>
	);
}
