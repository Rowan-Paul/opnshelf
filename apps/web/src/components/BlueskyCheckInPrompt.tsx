import { PermissionRequestDialog } from "#/components/settings/PermissionRequestDialog";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { useBlueskyCheckInPrompt } from "#/lib/use-watching-check-in";

/**
 * Asks once whether check-ins go to Bluesky (ADR 0060). Mounted at the root,
 * because the menu that started the check-in is gone by the time it is asked.
 */
export function BlueskyCheckInPrompt() {
	const { step, pending, answer, connect, dismiss } = useBlueskyCheckInPrompt();
	return (
		<>
			<Dialog open={step === "ask"} onOpenChange={(next) => !next && dismiss()}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Post check-ins to Bluesky?</DialogTitle>
						<DialogDescription>
							Opnshelf can post to Bluesky each time you start watching
							something, starting with this check-in. You can change this in
							Settings.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button
							variant="secondary"
							disabled={pending}
							onClick={() => void answer(false)}
						>
							Don’t post
						</Button>
						<Button disabled={pending} onClick={() => void answer(true)}>
							Always post
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<PermissionRequestDialog
				integration="bluesky"
				open={step === "permission"}
				pending={pending}
				onCancel={dismiss}
				onContinue={() => void connect()}
			/>
		</>
	);
}
