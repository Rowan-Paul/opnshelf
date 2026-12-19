import { CatchBoundary } from "@tanstack/react-router";
import { lazy, Suspense, useLayoutEffect, useRef } from "react";
import { useAccountDeletionGate } from "#/lib/use-account-deletion";

const AccountDeletionDialog = lazy(() => import("./AccountDeletionDialog"));

/**
 * Stands in for the dialog while its chunk loads, or if it fails to, so the
 * page stays blocked either way.
 */
function AccountDeletionBlock({
	checking = false,
	retry,
}: {
	checking?: boolean;
	retry?: () => void;
} = {}) {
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
			aria-busy={!retry}
			aria-label={
				checking ? "Checking account status" : "Deleting your account"
			}
			onCancel={(event) => event.preventDefault()}
			className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-background text-foreground"
		>
			{retry ? (
				<div className="flex h-full flex-col items-center justify-center gap-4 p-6">
					<p>Couldn’t check your account status. Please try again.</p>
					<button
						type="button"
						className="rounded border px-4 py-2"
						onClick={retry}
					>
						Try again
					</button>
				</div>
			) : (
				<p className="flex h-full items-center justify-center p-6">
					{checking
						? "Checking account status…"
						: "Loading account deletion status…"}
				</p>
			)}
		</dialog>
	);
}

/**
 * Site-wide block while a PDS deletion job runs. Mounted at the root so the
 * dialog comes back after a page reload — the job lives on the server, not in
 * the settings page that started it.
 */
export function AccountDeletionGate() {
	const { job, checking, initialError, refetch } = useAccountDeletionGate();
	if (!job) {
		return checking ? (
			<AccountDeletionBlock
				checking
				retry={initialError ? () => void refetch() : undefined}
			/>
		) : null;
	}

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
