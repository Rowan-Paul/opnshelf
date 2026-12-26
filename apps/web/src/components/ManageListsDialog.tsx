import { Check, Plus, X } from "lucide-react";
import type { RefObject } from "react";
import { LoadFailed } from "#/components/LoadFailed";
import { RowListSkeleton } from "#/components/skeletons";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { useListActions, useListItemStatus } from "#/lib/hooks";

interface ManageListsDialogProps {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	returnFocusRef?: RefObject<HTMLButtonElement | null>;
	title?: string;
	description?: string;
}

export default function ManageListsDialog({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	open,
	onOpenChange,
	returnFocusRef,
	title = "Manage lists",
	description = "Add or remove this item from your lists",
}: ManageListsDialogProps) {
	const {
		customListsWithStatus,
		userLists,
		listsForItem,
		isLoadError,
		refetch,
	} = useListItemStatus({
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	});

	const {
		addToList,
		removeFromList,
		toggleWatchlist,
		toggleFavorites,
		isPending,
		pendingRetry,
		cancelPendingAdd,
	} = useListActions({
		mediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
		observePendingAdds: open,
	});

	const isLoading =
		!userLists || !listsForItem || customListsWithStatus === undefined;

	const isWatchlist =
		listsForItem?.some((l) => l.listSlug === "watchlist" && l.isInList) ??
		false;
	const isFavorites =
		listsForItem?.some((l) => l.listSlug === "favorites" && l.isInList) ??
		false;

	const renderRow = (
		slug: string,
		label: string,
		member: boolean,
		toggle: () => void,
	) => {
		const pending = pendingRetry(slug);
		const queued = pending?.status === "queued";
		const waiting = pending?.status === "running";
		const unknown = pending?.status === "unconfirmed";
		return (
			<button
				key={slug}
				type="button"
				onClick={queued ? () => cancelPendingAdd(slug) : toggle}
				disabled={isPending || waiting || unknown}
				className="flex w-full items-center justify-between gap-2 rounded-md px-3 py-2.5 text-left text-sm transition-colors hover:bg-(--background-subtle)"
			>
				<span>{label}</span>
				{pending ? (
					<span className="text-(--foreground-muted) text-xs">
						{queued
							? "Pending · Cancel"
							: waiting
								? "Retrying…"
								: "Save unconfirmed"}
					</span>
				) : member ? (
					<Check className="size-4 text-success" />
				) : (
					<Plus className="size-4 text-(--foreground-muted)" />
				)}
			</button>
		);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="sm:max-w-[425px]"
				onCloseAutoFocus={(event) => {
					const trigger = returnFocusRef?.current;
					if (trigger?.isConnected) {
						event.preventDefault();
						trigger.focus();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>

				{isLoadError ? (
					<LoadFailed message="Couldn’t load your lists." onRetry={refetch} />
				) : isLoading ? (
					<RowListSkeleton rows={3} />
				) : (
					<div className="space-y-1 py-2">
						{renderRow("watchlist", "Watchlist", isWatchlist, () =>
							toggleWatchlist(isWatchlist),
						)}
						{renderRow("favorites", "Favorites", isFavorites, () =>
							toggleFavorites(isFavorites),
						)}
						{customListsWithStatus.map((list) =>
							renderRow(list.slug, list.name, list.isInList, () =>
								list.isInList
									? removeFromList(list.slug)
									: addToList(list.slug),
							),
						)}
					</div>
				)}

				<div className="mt-2 flex justify-end border-(--border) border-t pt-2">
					<button
						type="button"
						onClick={() => onOpenChange(false)}
						className="btn btn-secondary btn-sm gap-1.5"
					>
						<X className="size-3.5" />
						Close
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
