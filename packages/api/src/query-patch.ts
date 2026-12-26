import type { QueryClient, QueryKey } from "@tanstack/react-query";

type Change<TData> = { variables: object; apply: (data: TData) => TData };
type Stack<TData> = { base: TData; changes: Change<TData>[] };

const stacks = new WeakMap<object, Stack<never>>();

export function isMutationCurrent(queryClient: QueryClient, variables: object) {
	return queryClient
		.getMutationCache()
		.getAll()
		.some((mutation) => mutation.state.variables === variables);
}

function isRunning(queryClient: QueryClient, variables: object) {
	return queryClient
		.getMutationCache()
		.getAll()
		.some(
			({ state }) =>
				state.variables === variables && state.status === "pending",
		);
}

export async function patchQueryForMutation<TData extends object>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	variables: object,
	apply: (data: TData) => TData,
) {
	const read = () => queryClient.getQueryData<TData>(queryKey);
	const stackOf = (data: TData) =>
		stacks.get(data) as Stack<TData> | undefined;
	const show = (stack: Stack<TData>) => {
		const next = stack.changes.reduce(
			(data, change) => change.apply(data),
			stack.base,
		);
		const stored = queryClient.setQueryData<unknown>(queryKey, next);
		stacks.set(stored as TData, stack as unknown as Stack<never>);
	};
	if (!isMutationCurrent(queryClient, variables)) return { restore: () => {} };

	const before = read();
	await queryClient.cancelQueries({ queryKey });
	if (before === undefined || read() !== before) return { restore: () => {} };

	const shown = stackOf(before);
	const stack = shown?.changes.some((other) =>
		isRunning(queryClient, other.variables),
	)
		? shown
		: { base: before, changes: [] };
	const change = { variables, apply };
	stack.changes.push(change);
	show(stack);
	return {
		restore: () => {
			const current = read();
			if (current === undefined || stackOf(current) !== stack) return;
			stack.changes = stack.changes.filter((other) => other !== change);
			show(stack);
		},
	};
}
