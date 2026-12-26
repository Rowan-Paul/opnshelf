import { AlertTriangle, Loader2 } from "lucide-react";
import { useRef } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";

interface ConfirmRemoveDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	/** `undefined` for a whole show or season, whose exact count is unknown. */
	entryCount: number | undefined;
	onConfirm: () => void;
	isPending: boolean;
}

export default function ConfirmRemoveDialog({
	open,
	onOpenChange,
	title,
	entryCount,
	onConfirm,
	isPending,
}: ConfirmRemoveDialogProps) {
	// Radix only returns focus to its own trigger, and this dialog has none. When
	// it opens, focus is still on the control that asked for it.
	const openerRef = useRef<Element | null>(null);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				onOpenAutoFocus={() => {
					openerRef.current = document.activeElement;
				}}
				onCloseAutoFocus={(event) => {
					const opener = openerRef.current;
					if (opener instanceof HTMLElement && opener.isConnected) {
						event.preventDefault();
						opener.focus();
					}
				}}
			>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 text-warning" />
						Remove all watches?
					</DialogTitle>
					<DialogDescription>
						This will remove all{" "}
						{entryCount !== undefined && (
							<>
								<strong>{entryCount}</strong>{" "}
							</>
						)}
						watches of <strong>{title}</strong>. This action cannot be undone.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<button
						type="button"
						onClick={() => onOpenChange(false)}
						className="btn btn-secondary"
					>
						Cancel
					</button>
					<button
						type="button"
						onClick={() => {
							onConfirm();
						}}
						disabled={isPending}
						className="btn bg-destructive-solid text-white hover:bg-destructive-solid-hover"
					>
						{isPending ? (
							<>
								<Loader2 className="size-4 animate-spin" />
								Removing...
							</>
						) : (
							"Remove all"
						)}
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
