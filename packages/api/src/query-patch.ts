import { hashKey, type QueryClient, type QueryKey } from "@tanstack/react-query";

type Change<TData> = { variables: object; apply: (data: TData) => TData };
type Stack<TData> = { base: TData; changes: Change<TData>[] };

const stacks = new WeakMap<object, Stack<never>>();
const unsettledPatches = new WeakMap<object, string>();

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

export function settlePatch(
	queryClient: QueryClient,
	queryKey: QueryKey,
	variables: object,
) {
	unsettledPatches.delete(variables);
	const isLast = !queryClient
		.getMutationCache()
		.getAll()
		.some(
			({ state }) =>
				state.status === "pending" &&
				unsettledPatches.get(state.variables as object) === hashKey(queryKey),
		);
	if (isLast) void queryClient.invalidateQueries({ queryKey });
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

	unsettledPatches.set(variables, hashKey(queryKey));
	const before = read();
	const stackBefore = before && stackOf(before);
	await queryClient.cancelQueries({ queryKey });
	const now = read();
	if (before === undefined || now === undefined) return { restore: () => {} };
	if (!isMutationCurrent(queryClient, variables)) return { restore: () => {} };
	const shown = stackOf(now);
	const isSameRead =
		now === before ||
		(shown !== undefined && (shown === stackBefore || shown.base === before));
	if (!isSameRead) return { restore: () => {} };

	const stack = shown?.changes.some((other) =>
		isRunning(queryClient, other.variables),
	)
		? shown
		: { base: now, changes: [] };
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
