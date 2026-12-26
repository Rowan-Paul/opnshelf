import { getHttpStatus, isUnauthorizedError } from "@opnshelf/api";
import type { QueryFunctionContext } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppState } from "react-native";

/**
 * Shared policy for the two requests the app waits for at launch: who is signed
 * in, and whether that account is being deleted. Neither may give up after one
 * failure, because nothing else would ask again until the app restarts.
 */

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const LONGEST_RETRY_DELAY_MS = 15_000;
const DEADLINE_STEP_MS = 10_000;
const LONGEST_DEADLINE_MS = 30_000;

interface CheckState {
	data: unknown;
	error: unknown;
	errorUpdateCount: number;
}

/**
 * `refetchInterval` for a launch check: ask again, with backoff, until the first
 * answer. A 401 is an answer. Polling also stands in for a reconnect event,
 * which needs a native module this app does not have.
 */
export function launchCheckRetryDelay({
	state,
}: {
	state: CheckState;
}): number | false {
	const { data, error, errorUpdateCount } = state;
	if (data !== undefined || !error || isUnauthorizedError(error)) return false;
	// Retrying a 429 or another 4xx quickly only adds load.
	if ((getHttpStatus(error) ?? 500) < 500) return LONGEST_RETRY_DELAY_MS;
	return RETRY_DELAYS_MS[errorUpdateCount - 1] ?? LONGEST_RETRY_DELAY_MS;
}

/**
 * Runs a launch check with a time limit, so a dead connection fails in seconds
 * instead of at the network timeout. Each failure allows more time, so a
 * connection that is only very slow still gets its answer.
 */
export async function fetchWithDeadline<T>(
	{ client, queryKey, signal }: QueryFunctionContext,
	fetcher: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const failures = client.getQueryState(queryKey)?.errorUpdateCount ?? 0;
	// Hermes has no AbortSignal.any or AbortSignal.timeout.
	const controller = new AbortController();
	const abort = () => controller.abort();
	if (signal.aborted) abort();
	signal.addEventListener("abort", abort);
	const timer = setTimeout(
		abort,
		Math.min(DEADLINE_STEP_MS * (failures + 1), LONGEST_DEADLINE_MS),
	);
	try {
		return await fetcher(controller.signal);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", abort);
	}
}

/** Asks again right away when the app returns to the foreground. */
export function useRetryOnForeground(failed: boolean, retry: () => unknown) {
	useEffect(() => {
		if (!failed) return;
		const subscription = AppState.addEventListener("change", (state) => {
			if (state === "active") void retry();
		});
		return () => subscription.remove();
	}, [failed, retry]);
}
