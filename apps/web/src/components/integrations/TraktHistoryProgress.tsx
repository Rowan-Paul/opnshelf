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
			{percentage !== undefined && (
				<div className="space-y-2">
					<p className="flex flex-wrap items-baseline gap-x-2">
						<span className="font-bold text-3xl tabular-nums">
							{`${percentage}%`}
						</span>
						<span className="text-(--foreground-muted)">
							of known backlog processed
						</span>
					</p>
					<div
						role="progressbar"
						aria-label="Estimated Trakt import progress"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={percentage}
						className="h-2.5 overflow-hidden rounded-full bg-(--border)"
					>
						<div
							className="h-full rounded-full bg-(--accent)"
							style={{ width: `${percentage}%` }}
						/>
					</div>
				</div>
			)}
			{progress.remaining && (
				<p className="font-medium tabular-nums">{progress.remaining}</p>
			)}
			<p className="text-(--foreground-muted)">{progress.detail}</p>
		</section>
	);
}
