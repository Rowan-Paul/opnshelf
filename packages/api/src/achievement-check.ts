import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { achievementsControllerCheckAchievements } from "./generated/sdk.gen";
import type { AchievementUnlockDto } from "./generated/types.gen";

const SETTLE_MS = 600;
const listeners = new Set<() => void>();

export function requestAchievementCheck() {
	for (const listener of listeners) listener();
}

async function refreshShelves(queryClient: QueryClient) {
	const queryKey = [{ _id: "achievementsControllerGetAchievements" }];
	const firstLoadRunning = queryClient
		.getQueryCache()
		.findAll({ queryKey, fetchStatus: "fetching" })
		.some((query) => query.state.data === undefined);
	await queryClient.invalidateQueries({ queryKey });
	if (firstLoadRunning) await queryClient.invalidateQueries({ queryKey });
}

export function useAchievementCheck(
	userDid: string | undefined,
	onUnlock: (unlocks: AchievementUnlockDto[]) => void,
) {
	const queryClient = useQueryClient();
	const announce = useRef(onUnlock);
	useEffect(() => {
		announce.current = onUnlock;
	});

	useEffect(() => {
		if (!userDid) return;
		let active = true;
		let running = false;
		let requested = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const check = async () => {
			const progressChanged = requested;
			requested = false;
			running = true;
			let unlocks: AchievementUnlockDto[] = [];
			try {
				const { data } = await achievementsControllerCheckAchievements({
					throwOnError: true,
				});
				unlocks = data.unlocks;
			} catch {}
			running = false;
			if (!active) return;
			if (progressChanged || unlocks.length > 0) {
				void refreshShelves(queryClient);
			}
			if (unlocks.length > 0) announce.current(unlocks);
			if (requested) schedule();
		};
		const schedule = () => {
			clearTimeout(timer);
			timer = setTimeout(() => void check(), SETTLE_MS);
		};
		const request = () => {
			requested = true;
			if (!running) schedule();
		};

		listeners.add(request);
		schedule();
		return () => {
			active = false;
			clearTimeout(timer);
			listeners.delete(request);
		};
	}, [userDid, queryClient]);
}
