import type { QueryClient, QueryKey } from "@tanstack/react-query";

export async function patchQueryForMutation<TData>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	variables: object,
	patch: (data: TData) => TData,
) {
	const read = () => queryClient.getQueryData<TData>(queryKey);
	const wasCleared = !queryClient
		.getMutationCache()
		.getAll()
		.some((mutation) => mutation.state.variables === variables);
	if (wasCleared) return { restore: () => {} };

	const before = read();
	await queryClient.cancelQueries({ queryKey });
	if (before === undefined || read() !== before) return { restore: () => {} };

	const patched = queryClient.setQueryData<unknown>(queryKey, patch(before));
	return {
		restore: () => {
			if (read() === patched)
				queryClient.setQueryData<unknown>(queryKey, before);
		},
	};
}
