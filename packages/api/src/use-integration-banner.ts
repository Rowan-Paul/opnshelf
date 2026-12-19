import { useEffect, useReducer } from "react";
import type { SyncStatusDto } from "./generated/types.gen";
import { integrationBanner } from "./integrations";

/** Refresh elapsed time on successful polls; expire retry labels independently. */
export function useIntegrationBanner(
	statuses: readonly { data?: SyncStatusDto; dataUpdatedAt?: number }[],
) {
	const [, expireRetry] = useReducer((count: number) => count + 1, 0);
	const wallNow = Date.now();
	const checkedAt = Math.max(
		0,
		...statuses.map((status) => status.dataUpdatedAt ?? 0),
	);
	const nextExpiry = Math.min(
		...statuses.flatMap(({ data }) => {
			if (data?.syncState !== "waiting" || !data.nextCheckAt) return [];
			const expiry = Date.parse(data.nextCheckAt);
			return expiry > wallNow ? [expiry] : [];
		}),
	);
	useEffect(() => {
		if (!Number.isFinite(nextExpiry)) return;
		let timer: ReturnType<typeof setTimeout>;
		function scheduleExpiry() {
			const delay = nextExpiry - Date.now();
			if (delay <= 0) {
				expireRetry();
			} else {
				timer = setTimeout(scheduleExpiry, Math.min(delay, 2_147_483_647));
			}
		}
		scheduleExpiry();
		return () => clearTimeout(timer);
	}, [nextExpiry]);
	return integrationBanner(
		statuses.map((status) => status.data),
		checkedAt || wallNow,
		wallNow,
	);
}
