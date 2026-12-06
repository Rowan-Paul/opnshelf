import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
	listsControllerAcceptListAddRetryMutation,
	listsControllerCancelListAddRetryMutation,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetUserListsQueryKey,
	listsControllerListPendingAddsQueryKey,
} from "./generated/@tanstack/react-query.gen";
import { listsControllerListPendingAdds } from "./generated/sdk.gen";

type RetryIntent = {
	path: { slug: string };
	body: { mediaType: "movie" | "show"; mediaId: string; token: string };
};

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
		staleTime: 15_000,
		refetchInterval: (query) =>
			query.state.data?.some((row) => row.status !== "unconfirmed")
				? 15_000
				: false,
		retry: false,
	});
	const refetch = () => queryClient.invalidateQueries({ queryKey });
	const accept = useMutation({
		...listsControllerAcceptListAddRetryMutation(),
		onSuccess: refetch,
	});
	const cancel = useMutation({
		...listsControllerCancelListAddRetryMutation(),
		onSettled: refetch,
	});
	const previous = useRef<{ did?: string; ids: string[] }>({ ids: [] });
	useEffect(() => {
		if (!observe || !pending.data) return;
		const ids = pending.data.map((row) => row.token);
		if (
			previous.current.did === userDid &&
			previous.current.ids.some((id) => !ids.includes(id))
		) {
			void queryClient.invalidateQueries({
				queryKey: listsControllerGetListMembershipsQueryKey(),
			});
			void queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
		}
		previous.current = { did: userDid, ids };
	}, [observe, pending.data, queryClient, userDid]);

	return {
		rows: pending.data ?? [],
		accept: (intent: RetryIntent) => accept.mutateAsync(intent),
		cancel: (intent: RetryIntent) => cancel.mutateAsync(intent),
	};
}
