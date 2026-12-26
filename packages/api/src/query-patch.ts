import type { QueryClient, QueryKey } from "@tanstack/react-query";

export async function patchQueryForMutation<TData>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	variables: object,
	patch: (data: TData) => TData,
) {
	const isCurrent = () =>
		queryClient
			.getMutationCache()
			.getAll()
			.some((mutation) => mutation.state.variables === variables);
	if (isCurrent()) await queryClient.cancelQueries({ queryKey });
	const data = isCurrent()
		? queryClient.getQueryData<TData>(queryKey)
		: undefined;
	if (data !== undefined)
		queryClient.setQueryData<unknown>(queryKey, patch(data));
	return {
		restore: () => {
			if (data !== undefined && isCurrent())
				queryClient.setQueryData<unknown>(queryKey, data);
		},
	};
}
