import type { QueryClient, QueryKey } from "@tanstack/react-query";

export function snapshotQuery<TData>(
	queryClient: QueryClient,
	queryKey: QueryKey,
) {
	const find = () => queryClient.getQueryCache().find({ queryKey });
	const query = find();
	const data = queryClient.getQueryData<TData>(queryKey);
	return {
		data,
		restore: () => {
			if (data !== undefined && find() === query)
				queryClient.setQueryData(queryKey, data);
		},
	};
}
