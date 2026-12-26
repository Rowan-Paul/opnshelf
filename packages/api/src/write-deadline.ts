import type {
	MutationFunctionContext,
	UseMutationOptions,
} from "@tanstack/react-query";

const WRITE_DEADLINE_MS = 30_000;

export function withWriteDeadline<TData, TError, TVariables extends object>(
	options: UseMutationOptions<TData, TError, TVariables>,
): UseMutationOptions<TData, TError, TVariables> {
	const { mutationFn } = options;
	if (!mutationFn) return options;
	return {
		...options,
		networkMode: "always",
		mutationFn: async (
			variables: TVariables,
			context: MutationFunctionContext,
		) => {
			const signal = AbortSignal.timeout(WRITE_DEADLINE_MS);
			try {
				return await mutationFn({ ...variables, signal }, context);
			} catch (error) {
				if (!signal.aborted) throw error;
				const timeout = new Error(
					"Saving took too long. Check that it was saved before you try again.",
				);
				timeout.name = "TimeoutError";
				throw Object.assign(timeout, diagnostics(error));
			}
		},
	};
}

function diagnostics(error: unknown) {
	if (typeof error !== "object" || error === null) return {};
	const { apiOperation, apiRequestCreated, apiResponseReceived } =
		error as Record<string, unknown>;
	return { apiOperation, apiRequestCreated, apiResponseReceived };
}
