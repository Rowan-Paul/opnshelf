import {
	type AccountDeletionJobDto,
	type BlockingAccountDeletionJob,
	getBlockingAccountDeletionJob,
	isActiveAccountDeletionStatus,
	isUnauthorizedError,
	usersControllerGetMyAccountDeletionOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { forgetAccount } from "@/lib/recent-accounts";

function useAccountDeletionQuery() {
	const { isAuthenticated } = useAuth();
	return useQuery({
		...usersControllerGetMyAccountDeletionOptions(),
		enabled: isAuthenticated,
		refetchInterval: (query) =>
			query.state.data && isActiveAccountDeletionStatus(query.state.data.status)
				? 2000
				: false,
		retry: false,
	});
}

export function useAccountDeletionJob(): AccountDeletionJobDto | null {
	return useAccountDeletionQuery().data ?? null;
}

/** Only the root gate signs out. Settings reads the same job without
 * also running the sign-out effect. */
export function useAccountDeletionGate() {
	const { isAuthenticated, user, signOut } = useAuth();
	const { data, error, isPending } = useAccountDeletionQuery();
	const did = isAuthenticated ? user?.did : undefined;
	const [observed, setObserved] = useState<{
		did: string;
		job: BlockingAccountDeletionJob<AccountDeletionJobDto>;
	} | null>(null);
	const previous = observed?.did === did ? (observed?.job ?? null) : null;
	const job = did
		? getBlockingAccountDeletionJob<AccountDeletionJobDto>(
				data ?? null,
				previous,
				!!error && isUnauthorizedError(error),
			)
		: null;
	// Remember the accepted job before paint. This also keeps it visible if
	// logout invalidates the query one render before clearing the current user.
	if (job !== previous || (observed && observed.did !== did)) {
		setObserved(job && did ? { did, job } : null);
	}

	const signOutStarted = useRef<string | null>(null);
	useEffect(() => {
		if (!did || !job) {
			signOutStarted.current = null;
			return;
		}
		if (isActiveAccountDeletionStatus(job.status)) {
			void forgetAccount(did);
		}
		if (
			(job.status === "completed" || job.status === "signing_out") &&
			signOutStarted.current !== job.id
		) {
			signOutStarted.current = job.id;
			void signOut();
		}
	}, [did, job, signOut]);

	return { job, checking: !!did && isPending };
}

export function isAccountDeletionRunning(
	job: { status: string } | null,
): boolean {
	return !!job && isActiveAccountDeletionStatus(job.status);
}
