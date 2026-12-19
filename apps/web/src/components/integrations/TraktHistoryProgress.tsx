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
				<h3 className="font-semibold">{progress.heading}</h3>
				{progress.percent !== undefined && (
					<span className="font-medium tabular-nums">{progress.percent}%</span>
				)}
			</div>
			{progress.percent !== undefined && (
				<div
					aria-label="Trakt catch-up progress"
					aria-valuemax={100}
					aria-valuemin={0}
					aria-valuenow={progress.percent}
					className="h-2 overflow-hidden rounded-full bg-(--border)"
					role="progressbar"
				>
					<div
						className="h-full rounded-full bg-(--accent)"
						style={{ width: `${progress.percent}%` }}
					/>
				</div>
			)}
			<p className="text-(--foreground-muted)">{progress.detail}</p>
			{(progress.remaining || progress.review) && (
				<p className="font-medium tabular-nums">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</p>
			)}
		</section>
	);
}
