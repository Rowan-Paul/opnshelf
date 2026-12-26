/**
 * Stands in for a dialog's editor when the value it would edit could not be
 * read, so a failed read never looks like there is nothing to replace.
 */
export function LoadFailed({
	message,
	onRetry,
}: {
	message: string;
	onRetry: () => void;
}) {
	return (
		<div role="alert" className="flex flex-col items-start gap-3 py-2">
			<p className="text-(--foreground-muted) text-sm">{message}</p>
			<button
				type="button"
				onClick={onRetry}
				className="btn btn-secondary btn-sm"
			>
				Try again
			</button>
		</div>
	);
}
