interface LoadMoreButtonProps {
	onLoadMore: () => void;
	isLoading?: boolean;
}

/** The Web App's way to show more of a long page (ADR 0033): never on scroll. */
export function LoadMoreButton({
	onLoadMore,
	isLoading = false,
}: LoadMoreButtonProps) {
	return (
		<div className="flex justify-center">
			<button
				type="button"
				disabled={isLoading}
				onClick={onLoadMore}
				className="btn btn-secondary"
			>
				{isLoading ? "Loading…" : "Load more"}
			</button>
		</div>
	);
}
