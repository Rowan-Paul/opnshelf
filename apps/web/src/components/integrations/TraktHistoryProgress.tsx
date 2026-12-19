import { type SyncStatusDto, traktHistoryProgress } from "@opnshelf/api";

export function TraktHistoryProgress({ status }: { status: SyncStatusDto }) {
	const progress = traktHistoryProgress(status);
	if (!progress) return null;
	return (
		<section
			aria-label="Trakt import progress"
			className="mt-4 space-y-2 rounded-xl border border-(--border) bg-(--background-subtle) p-4 text-sm"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h3 aria-live="polite" className="font-semibold">
					{progress.heading}
				</h3>
			</div>
			<p className="text-(--foreground-muted)">{progress.detail}</p>
			{(progress.remaining || progress.review) && (
				<p className="font-medium tabular-nums">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</p>
			)}
		</section>
	);
}
