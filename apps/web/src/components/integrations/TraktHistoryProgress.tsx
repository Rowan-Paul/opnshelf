import { type SyncStatusDto, traktHistoryProgress } from "@opnshelf/api";

export function TraktHistoryProgress({
	status,
	checkedAt,
}: {
	status: SyncStatusDto;
	checkedAt?: number;
}) {
	const progress = traktHistoryProgress(status, checkedAt);
	if (!progress) return null;
	const { percentage, elapsed } = progress;
	return (
		<section
			aria-label="Trakt import progress"
			className="mt-4 space-y-2 rounded-xl border border-(--border) bg-(--background-subtle) p-4 text-sm"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h3 aria-live="polite" className="font-semibold">
					{progress.heading}
				</h3>
				{elapsed && (
					<p className="text-(--foreground-muted) tabular-nums">{elapsed}</p>
				)}
			</div>
			<p className="text-(--foreground-muted)">{progress.detail}</p>
			{percentage !== undefined && (
				<div className="space-y-1">
					<p className="text-(--foreground-muted) text-xs tabular-nums">
						{`${percentage}% of known backlog processed`}
					</p>
					<div
						role="progressbar"
						aria-label="Estimated Trakt import progress"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={percentage}
						className="h-2 overflow-hidden rounded-full bg-(--border)"
					>
						<div
							className="h-full rounded-full bg-(--foreground-muted)"
							style={{ width: `${percentage}%` }}
						/>
					</div>
				</div>
			)}
			{(progress.remaining || progress.review) && (
				<p className="font-medium tabular-nums">
					{[progress.remaining, progress.review].filter(Boolean).join(" · ")}
				</p>
			)}
		</section>
	);
}
