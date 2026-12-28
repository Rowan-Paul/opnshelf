import { requestAchievementCheck } from "@opnshelf/api";
import { nowMs } from "@opnshelf/api/time";

const MIN_AWAY_MS = 5 * 60 * 1000;

/** Check again when a tab comes back after a while, to pick up synced Watches. */
export function requestAchievementCheckOnReturn() {
	let hiddenAt: number | undefined;
	const onChange = () => {
		if (document.visibilityState === "hidden") hiddenAt = nowMs();
		else if (hiddenAt !== undefined && nowMs() - hiddenAt >= MIN_AWAY_MS)
			requestAchievementCheck();
	};
	document.addEventListener("visibilitychange", onChange);
	return () => document.removeEventListener("visibilitychange", onChange);
}
