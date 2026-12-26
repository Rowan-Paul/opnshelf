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
	const patched =
		data !== undefined &&
		queryClient.setQueryData<unknown>(queryKey, patch(data));
	return {
		restore: () => {
			if (data !== undefined && queryClient.getQueryData(queryKey) === patched)
				queryClient.setQueryData<unknown>(queryKey, data);
		},
	};
}
