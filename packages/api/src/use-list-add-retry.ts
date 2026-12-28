import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
	listsControllerAcceptListAddRetryMutation,
	listsControllerCancelListAddRetryMutation,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetPublicUserListQueryKey,
	listsControllerGetPublicUserListsQueryKey,
	listsControllerGetUserListsQueryKey,
	listsControllerListPendingAddsQueryKey,
} from "./generated/@tanstack/react-query.gen";
import { listsControllerListPendingAdds } from "./generated/sdk.gen";
import { isMutationCurrent } from "./query-patch";

type RetryIntent = {
	path: { slug: string };
	body: { mediaType: "movie" | "show"; mediaId: string; token: string };
};

function refreshListViews(
	queryClient: ReturnType<typeof useQueryClient>,
	userDid: string | undefined,
	slugs?: string[],
) {
	void queryClient.invalidateQueries({
		queryKey: listsControllerGetListMembershipsQueryKey(),
	});
	void queryClient.invalidateQueries({
		queryKey: listsControllerGetUserListsQueryKey(),
	});
	if (!userDid) return;
	void queryClient.invalidateQueries({
		queryKey: listsControllerGetPublicUserListsQueryKey({ path: { userDid } }),
	});
	if (!slugs) {
		const [detailKey] = listsControllerGetPublicUserListQueryKey({
			path: { userDid, slug: "" },
		});
		void queryClient.invalidateQueries({
			queryKey: [{ ...detailKey, path: { userDid } }],
		});
		return;
	}
	for (const slug of slugs) {
		void queryClient.invalidateQueries({
			queryKey: listsControllerGetPublicUserListQueryKey({
				path: { userDid, slug },
			}),
		});
	}
}

export function useListAddRetry(userDid: string | undefined, observe: boolean) {
	const queryClient = useQueryClient();
	const queryKey = [
		...listsControllerListPendingAddsQueryKey(),
		userDid,
	] as const;
	const pending = useQuery({
		queryKey,
		queryFn: async ({ signal }) =>
			(await listsControllerListPendingAdds({ signal, throwOnError: true }))
				.data,
		enabled: !!userDid && observe,
		refetchInterval: (query) => (query.state.data?.length ? 15_000 : false),
		retry: false,
	});
	const refetch = () => queryClient.invalidateQueries({ queryKey });
	const accept = useMutation({
		...listsControllerAcceptListAddRetryMutation(),
		onSuccess: (_, intent) => {
			if (!isMutationCurrent(queryClient, intent)) return;
			refreshListViews(queryClient, userDid, [intent.path.slug]);
			return refetch();
		},
	});
	const cancel = useMutation({
		...listsControllerCancelListAddRetryMutation(),
		onSettled: (_data, _error, intent) => {
			if (isMutationCurrent(queryClient, intent)) return refetch();
		},
	});
	const answer = async (
		intent: RetryIntent,
		request: Promise<unknown>,
	): Promise<"signed-out" | undefined> => {
		try {
			await request;
		} catch (error) {
			if (isMutationCurrent(queryClient, intent)) throw error;
		}
		return isMutationCurrent(queryClient, intent) ? undefined : "signed-out";
	};
	const previous = useRef<
		{ did?: string; rows: { token: string; slug: string }[] } | undefined
	>(undefined);
	useEffect(() => {
		if (!observe || !userDid) {
			previous.current = undefined;
			return;
		}
		if (pending.isFetching || !pending.data) return;
		const prior = previous.current;
		if (!prior || prior.did !== userDid) {
			refreshListViews(queryClient, userDid);
		} else {
			const tokens = new Set(pending.data.map((row) => row.token));
			const completed = prior.rows.filter((row) => !tokens.has(row.token));
			if (completed.length) {
				refreshListViews(queryClient, userDid, [
					...new Set(completed.map((row) => row.slug)),
				]);
			}
		}
		previous.current = { did: userDid, rows: pending.data };
	}, [observe, pending.data, pending.isFetching, queryClient, userDid]);

	return {
		rows: pending.data ?? [],
		accept: (intent: RetryIntent) =>
			answer(intent, accept.mutateAsync(intent)),
		cancel: (intent: RetryIntent) =>
			answer(intent, cancel.mutateAsync(intent)),
	};
}
