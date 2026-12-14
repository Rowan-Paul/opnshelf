import {
	RELEASE_PLATFORM_NAMES,
	RELEASE_PLATFORMS,
	type ReleaseNote,
	releaseAvailabilityLabel,
	releaseNoteDate,
} from "@opnshelf/api";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { MarkdownContent } from "#/components/MarkdownContent";
import { useReleaseNotesLink } from "#/components/release-notes/ReleaseNotesDialog";
import { useReleaseNotes } from "#/lib/use-release-notes";

export function ReleaseAvailability({ entry }: { entry: ReleaseNote }) {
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
export function ReleaseNotesSkeleton({
	embedded = false,
}: {
	embedded?: boolean;
} = {}) {
	return (
		<section
			className={
				embedded ? "space-y-8" : "mx-auto max-w-3xl space-y-8 px-4 py-8"
			}
			aria-label="Loading release notes"
		>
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
export function ReleaseNotesPage({
	slug,
	embedded = false,
}: {
	slug?: string;
	embedded?: boolean;
}) {
	const openNotes = useReleaseNotesLink();
	const notes = useReleaseNotes({ history: !slug });
	if (!notes.data && notes.isPending)
		return <ReleaseNotesSkeleton embedded={embedded} />;
	const entry = notes.data?.find((item) => item.slug === slug);
	return (
		<div className={embedded ? undefined : "container-app py-8 sm:py-10"}>
			<div className="mx-auto max-w-3xl">
				{slug && (
					<Link
						to="/whats-new"
						onClick={embedded ? (event) => openNotes(event) : undefined}
						className="mb-6 inline-flex items-center gap-2 text-(--foreground-muted) text-sm hover:text-(--foreground)"
					>
						<ArrowLeft className="size-4" />
						All release notes
					</Link>
				)}
				{(!embedded || slug) && (
					<header className="mb-6 space-y-3">
						<h1 className={embedded ? "text-display-3" : "text-display-1"}>
							{slug
								? (entry?.title ??
									(notes.data ? "Release note not found" : "Release notes"))
								: "What’s new"}
						</h1>
						{!slug && (
							<p className="text-(--foreground-muted)">
								The latest improvements, and how to use them.
							</p>
						)}
						{entry && (
							<time
								className="block text-(--foreground-muted) text-sm"
								dateTime={entry.publishedAt}
							>
								{releaseNoteDate(entry.publishedAt)}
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
								? "Couldn’t refresh release notes. Showing the last loaded version."
								: "Couldn’t load release notes."}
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
								This release note isn’t available. Browse the history for
								published updates.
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
									Our next release notes will appear here. Check back for the
									latest improvements.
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
										{releaseNoteDate(note.publishedAt)}
									</time>
									<h2
										className={
											embedded
												? "font-display font-semibold text-lg"
												: "text-display-3"
										}
									>
										<Link
											to="/whats-new/$slug"
											params={{ slug: note.slug }}
											onClick={
												embedded
													? (event) => openNotes(event, note.slug)
													: undefined
											}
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
		</div>
	);
}
