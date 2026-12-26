import {
	type AccountDeletionJobDto,
	type BlockingAccountDeletionJob,
	getBlockingAccountDeletionJob,
	isActiveAccountDeletionStatus,
	isUnauthorizedError,
	usersControllerGetMyAccountDeletion,
	usersControllerGetMyAccountDeletionQueryKey,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { forgetAccount } from "@/lib/recent-accounts";
import {
	fetchWithDeadline,
	launchCheckRetryDelay,
	useRetryOnForeground,
} from "@/lib/session-check";

function useAccountDeletionQuery() {
	const { isAuthenticated } = useAuth();
	return useQuery({
		queryKey: usersControllerGetMyAccountDeletionQueryKey(),
		queryFn: (context) =>
			fetchWithDeadline(context, async (signal) => {
				const { data } = await usersControllerGetMyAccountDeletion({
					signal,
					throwOnError: true,
				});
				return data;
			}),
		enabled: isAuthenticated,
		refetchInterval: (query) =>
			query.state.data && isActiveAccountDeletionStatus(query.state.data.status)
				? 2000
				: launchCheckRetryDelay(query),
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
	const { data, error, errorUpdateCount, isPending, refetch } =
		useAccountDeletionQuery();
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

	// The auth provider can remember a refreshed user even when its DID is unchanged.
	useEffect(() => {
		if (!user || !did || !job || !isActiveAccountDeletionStatus(job.status))
			return;
		// Let the provider's rememberAccount effect enqueue its write first.
		let cancelled = false;
		queueMicrotask(() => {
			if (!cancelled) void forgetAccount(did);
		});
		return () => {
			cancelled = true;
		};
	}, [did, job, user]);

	const signOutStarted = useRef<string | null>(null);
	useEffect(() => {
		if (!did || !job) {
			signOutStarted.current = null;
			return;
		}

		if (
			(job.status === "completed" || job.status === "signing_out") &&
			signOutStarted.current !== job.id
		) {
			signOutStarted.current = job.id;
			void signOut();
		}
	}, [did, job, signOut]);

	// Stays true while the next attempt runs, so the message does not blink on
	// every automatic retry.
	const initialError =
		!!did &&
		data === undefined &&
		errorUpdateCount > 0 &&
		!isUnauthorizedError(error);
	useRetryOnForeground(initialError, refetch);
	return {
		job,
		checking: !!did && (isPending || (data === undefined && !!error)),
		initialError,
		refetch,
	};
}

export function isAccountDeletionRunning(
	job: { status: string } | null,
): boolean {
	return !!job && isActiveAccountDeletionStatus(job.status);
}
