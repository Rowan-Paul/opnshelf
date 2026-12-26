import type { QueryClient, QueryKey } from "@tanstack/react-query";

export async function cancelAndPatchQuery<TData>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	patch: (data: TData) => TData,
) {
	const find = () => queryClient.getQueryCache().find({ queryKey });
	const query = find();
	await queryClient.cancelQueries({ queryKey });
	const data =
		find() === query ? queryClient.getQueryData<TData>(queryKey) : undefined;
	if (data !== undefined)
		queryClient.setQueryData<unknown>(queryKey, patch(data));
	return {
		restore: () => {
			if (data !== undefined && find() === query)
				queryClient.setQueryData<unknown>(queryKey, data);
		},
	};
}
