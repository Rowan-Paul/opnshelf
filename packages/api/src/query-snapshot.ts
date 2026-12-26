import type { QueryClient, QueryKey } from "@tanstack/react-query";

export async function cancelAndSnapshotQuery<TData>(
	queryClient: QueryClient,
	queryKey: QueryKey,
) {
	const find = () => queryClient.getQueryCache().find({ queryKey });
	const query = find();
	await queryClient.cancelQueries({ queryKey });
	const data =
		find() === query ? queryClient.getQueryData<TData>(queryKey) : undefined;
	return {
		data,
		restore: () => {
			if (data !== undefined && find() === query)
				queryClient.setQueryData(queryKey, data);
		},
	};
}
