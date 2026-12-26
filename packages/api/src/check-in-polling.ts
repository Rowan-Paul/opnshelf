import type { CheckInsDto } from "./generated/types.gen";
import { epochMs, nowMs } from "./time";

const CHECK_IN_ACTIVE_POLL_MS = 10_000;
const CHECK_IN_IDLE_POLL_MS = 60_000;

export function ownCheckInPollMs(checkIns: CheckInsDto | undefined): number {
	return checkIns?.items.length
		? CHECK_IN_ACTIVE_POLL_MS
		: CHECK_IN_IDLE_POLL_MS;
}

export function visibleCheckInsPollMs(
	checkIns: CheckInsDto | undefined,
): number {
	const now = nowMs();
	const nextEnd = Math.min(
		...(checkIns?.items ?? []).map(({ endsAt }) =>
			endsAt ? epochMs(endsAt) - now + 1_000 : CHECK_IN_IDLE_POLL_MS,
		),
	);
	return Math.min(
		Math.max(nextEnd, CHECK_IN_ACTIVE_POLL_MS),
		CHECK_IN_IDLE_POLL_MS,
	);
}
