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
import { useAuth } from "#/lib/auth-context";
import { forgetAccount } from "#/lib/recent-accounts";

type AccountDeletionAnswer = AccountDeletionJobDto | null | undefined;

/** Either answer can be the older one, but a newer job always replaces an older
 * one. For the same job the query wins, because only the query is polled. */
function latestAccountDeletion(
	polled: AccountDeletionAnswer,
	session: AccountDeletionAnswer,
): AccountDeletionAnswer {
	if (polled === undefined) return session;
	if (session && (!polled || session.createdAt > polled.createdAt))
		return session;
	return polled;
}

/**
 * `/auth/me` carries the deletion state, so the page is covered in the render
 * that shows the account, and nobody waits for a second request. The query
 * takes that state over as its first answer and asks the API from then on. It
 * asks at once only when the API left the field out, and the page stays usable
 * meanwhile: the API refuses the account's writes itself (ADR 0064).
 */
function useAccountDeletionQuery() {
	const { isAuthenticated, user } = useAuth();
	const session = user?.accountDeletion;
	const { data, error } = useQuery({
		...usersControllerGetMyAccountDeletionOptions(),
		// The generated query type leaves out the null that the API can answer.
		initialData: session as AccountDeletionJobDto | undefined,
		enabled: isAuthenticated,
		refetchInterval: (query) => {
			const job = latestAccountDeletion(query.state.data, session);
			return job && isActiveAccountDeletionStatus(job.status) ? 2000 : false;
		},
		retry: false,
	});
	return { data: latestAccountDeletion(data, session), error };
}

export function useAccountDeletionJob(): AccountDeletionJobDto | null {
	return useAccountDeletionQuery().data ?? null;
}

/** Only the root gate signs out. Settings reads the same job without
 * also running the sign-out effect. */
export function useAccountDeletionGate() {
	const { isAuthenticated, user, logout } = useAuth();
	const { data, error } = useAccountDeletionQuery();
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
			void logout();
		}
	}, [did, job, logout]);

	return job;
}

export function isAccountDeletionRunning(
	job: { status: string } | null,
): boolean {
	return !!job && isActiveAccountDeletionStatus(job.status);
}
