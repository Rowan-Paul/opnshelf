import { CatchBoundary } from "@tanstack/react-router";
import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { useAccountDeletionGate } from "#/lib/use-account-deletion";

const AccountDeletionDialog = lazy(() => import("./AccountDeletionDialog"));

/**
 * Stands in for the dialog while its chunk loads, or if it fails to, so the
 * page stays blocked either way.
 */
function AccountDeletionBlock() {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		dialog.showModal();
		return () => dialog.close();
	}, []);
	return (
		<dialog
			ref={ref}
			role="alertdialog"
			aria-modal="true"
			aria-busy="true"
			aria-label="Deleting your account"
			onCancel={(event) => event.preventDefault()}
			className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-background text-foreground"
		>
			<p className="flex h-full items-center justify-center p-6">
				Loading account deletion status…
			</p>
		</dialog>
	);
}

/**
 * Site-wide block while a PDS deletion job runs. Mounted at the root so the
 * dialog comes back after a page reload — the job lives on the server, not in
 * the settings page that started it.
 */
export function AccountDeletionGate() {
	const job = useAccountDeletionGate();
	if (!job) return null;

	return (
		<>
			{(job.status === "completed" || job.status === "signing_out") && (
				<div aria-hidden="true" className="fixed inset-0 z-50 bg-background" />
			)}
			<CatchBoundary
				getResetKey={() => 0}
				errorComponent={() => <AccountDeletionBlock />}
			>
				<Suspense fallback={<AccountDeletionBlock />}>
					<AccountDeletionDialog job={job} />
				</Suspense>
			</CatchBoundary>
		</>
	);
}
