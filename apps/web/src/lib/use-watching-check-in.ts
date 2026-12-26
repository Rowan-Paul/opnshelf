import {
	authControllerPermissionsMutation,
	type BlueskyCrossPostResultDto,
	type CheckInsDto,
	checkInsControllerAnswerBlueskyPromptMutation,
	checkInsControllerCancelMutation,
	checkInsControllerFinishMutation,
	checkInsControllerFollowingQueryKey,
	checkInsControllerOwn,
	checkInsControllerOwnQueryKey,
	checkInsControllerPostToBlueskyMutation,
	checkInsControllerProfileQueryKey,
	checkInsControllerStartMutation,
	getCheckInSuggestion,
	invalidateWatchActivityQueries,
	ownCheckInPollMs,
	type StartCheckInDto,
	showsControllerGetShowWatchHistory,
	usersControllerGetMySettingsQueryKey,
	type WatchingCheckInDto,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useAuth } from "#/lib/auth-context";
import {
	forgetBlueskyCheckIn,
	readBlueskyCheckIn,
	rememberBlueskyCheckIn,
} from "#/lib/bluesky-connect-return";
import {
	cachedCompletionProgress,
	celebrateWatchCompletion,
} from "#/lib/watch-completion";

/** Posts a running check-in to Bluesky. A failure offers a retry in the toast. */
function usePostCheckInToBluesky() {
	const blueskyPost = useMutation({
		...checkInsControllerPostToBlueskyMutation(),
		mutationKey: ["check-in", "bluesky-post"],
	});
	// Awaited instead of using mutate callbacks, which are dropped when the
	// menu or sheet that started the check-in unmounts.
	const postToBluesky = async (rkey: string): Promise<void> => {
		const result: BlueskyCrossPostResultDto = await blueskyPost
			.mutateAsync({ path: { rkey } })
			.catch(() => ({ status: "failed" }));
		if (result.status === "posted" && result.url) {
			toast.success("Posted to Bluesky", {
				action: {
					label: "View post",
					onClick: () => {
						window.open(result.url, "_blank", "noopener,noreferrer");
					},
				},
			});
		} else if (result.status === "failed") {
			toast.error("Couldn't post to Bluesky", {
				action: { label: "Retry", onClick: () => void postToBluesky(rkey) },
			});
		} else {
			toast.error("Not posted to Bluesky. This check-in can’t be posted.");
		}
	};
	return postToBluesky;
}

const blueskyPromptKey = (did?: string) =>
	["bluesky-check-in-prompt", did] as const;

interface BlueskyPrompt {
	rkey: string;
	/** Cross-posts still have to be connected after a yes. */
	connect: boolean;
	step: "ask" | "permission";
}

/** The first-time question whether check-ins are posted to Bluesky (ADR 0060). */
export function useBlueskyCheckInPrompt() {
	const { user, userSettings } = useAuth();
	const client = useQueryClient();
	const postToBluesky = usePostCheckInToBluesky();
	const queryKey = blueskyPromptKey(user?.did);
	const { data: prompt } = useQuery<BlueskyPrompt | null>({
		queryKey,
		queryFn: () => null,
		enabled: false,
	});
	const save = useMutation({
		...checkInsControllerAnswerBlueskyPromptMutation(),
		mutationKey: ["check-in", "bluesky-prompt"],
	});
	const permission = useMutation({
		...authControllerPermissionsMutation(),
		mutationKey: ["auth", "permissions", "change"],
	});
	const dismiss = () => client.setQueryData(queryKey, null);
	const saveAnswer = async (rkey: string, post: boolean) => {
		let saved: boolean;
		try {
			({ saved } = await save.mutateAsync({ path: { rkey }, body: { post } }));
		} catch {
			toast.error("Couldn’t save your choice. Try again.");
			return;
		}
		dismiss();
		void client.invalidateQueries({
			queryKey: usersControllerGetMySettingsQueryKey(),
		});
		if (!saved) {
			toast.error(
				"Nothing was posted. You can choose in Settings whether check-ins go to Bluesky.",
			);
			return;
		}
		if (post) await postToBluesky(rkey);
	};

	// Back from connecting Bluesky: finish the yes that started it. Runs once per
	// page load, and not on the sign-in page, which is about to navigate away.
	const resumed = useRef(false);
	const connected = userSettings?.blueskyCrossPostEnabled;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, when both are known
	useEffect(() => {
		if (resumed.current || !user || connected === undefined) return;
		if (window.location.pathname === "/auth/complete") return;
		resumed.current = true;
		const pending = readBlueskyCheckIn();
		forgetBlueskyCheckIn();
		if (connected && pending?.granted && pending.did === user.did)
			void saveAnswer(pending.rkey, true);
	}, [user, connected]);

	return {
		step: user && prompt ? prompt.step : null,
		pending: save.isPending || permission.isPending,
		/** Asked again on the next check-in. */
		dismiss,
		answer: async (post: boolean) => {
			if (!prompt) return;
			// Nothing is saved until Bluesky is connected.
			if (post && prompt.connect)
				client.setQueryData(queryKey, { ...prompt, step: "permission" });
			else await saveAnswer(prompt.rkey, post);
		},
		connect: async () => {
			if (!prompt || !user) return;
			try {
				const { authorizationUrl } = await permission.mutateAsync({
					body: { integration: "bluesky", action: "connect" },
				});
				// Closed while the request was running.
				const current = client.getQueryData<BlueskyPrompt | null>(queryKey);
				if (current?.step !== "permission" || current.rkey !== prompt.rkey)
					return;
				rememberBlueskyCheckIn({
					did: user.did,
					rkey: prompt.rkey,
					returnTo: window.location.pathname,
				});
				window.location.assign(authorizationUrl);
			} catch (error) {
				toast.error(
					error instanceof Error ? error.message : "Couldn’t connect Bluesky",
				);
			}
		},
	};
}

export function useWatchingCheckIn(poll = false, enabled = true) {
	const { user } = useAuth();

	const client = useQueryClient();
	const queryKey = [...checkInsControllerOwnQueryKey(), user?.did] as const;
	const completedKey = ["completed-check-in", user?.did] as const;

	const clearSuggestion = () => client.setQueryData(completedKey, null);
	const updateWatches = (item: WatchingCheckInDto) => {
		const { seasonNumber, episodeNumber, mediaId, startedAt, userDid } = item;
		const before = cachedCompletionProgress(client, mediaId, userDid);
		void invalidateWatchActivityQueries(client);
		if (seasonNumber == null || episodeNumber == null || !before) return;
		void showsControllerGetShowWatchHistory({
			path: { userDid, showId: mediaId },
		})
			.then(({ data }) => {
				if (
					data?.some(
						(entry) =>
							entry.seasonNumber === seasonNumber &&
							entry.episodeNumber === episodeNumber &&
							entry.watchedDate === startedAt,
					)
				) {
					return celebrateWatchCompletion(before, seasonNumber);
				}
			})
			.catch(() => {});
	};
	const refresh = () => {
		void client.invalidateQueries({ queryKey });
		void client.invalidateQueries({
			queryKey: checkInsControllerFollowingQueryKey(),
		});
		void client.invalidateQueries({
			queryKey: checkInsControllerProfileQueryKey({
				path: { did: user?.did ?? "" },
			}),
		});
	};
	const query = useQuery<CheckInsDto>({
		queryKey,
		enabled: !!user && enabled,
		refetchInterval: poll ? ({ state }) => ownCheckInPollMs(state.data) : false,
		retry: false,
		staleTime: 5_000,
		queryFn: async ({ signal }) => {
			const previous = client.getQueryData<CheckInsDto>(queryKey)?.items[0];
			const { data: result } = await checkInsControllerOwn({
				signal,
				throwOnError: true,
			});
			if (
				previous &&
				!result.items.some((item) => item.rkey === previous.rkey)
			) {
				updateWatches(previous);
			}
			return result;
		},
	});
	const start = useMutation({
		...checkInsControllerStartMutation(),
		mutationKey: ["check-in", "start"],
		onSuccess: (item) => {
			clearSuggestion();
			client.setQueryData<CheckInsDto>(queryKey, { items: [item] });
			refresh();
		},
		onError: () => {
			refresh();
			toast.error(
				"Couldn’t start watching. Check your current check-in and try again.",
			);
		},
	});
	const finish = useMutation({
		...checkInsControllerFinishMutation(),
		mutationKey: ["check-in", "finish"],
		onMutate: ({ path }) =>
			client
				.getQueryData<CheckInsDto>(queryKey)
				?.items.find((item) => item.rkey === path.rkey),
		onSuccess: (result, _, previous) => {
			if (previous && !result.items.length) {
				client.setQueryData(completedKey, previous);
			}
			client.setQueryData(queryKey, result);
			if (
				previous &&
				!result.items.some((item) => item.rkey === previous.rkey)
			) {
				updateWatches(previous);
			}
		},
		onError: () => toast.error("Couldn’t log this Watch yet. Try again."),
		onSettled: refresh,
	});
	const cancel = useMutation({
		...checkInsControllerCancelMutation(),
		mutationKey: ["check-in", "cancel"],
		onSuccess: (result) => client.setQueryData(queryKey, result),
		onError: () => toast.error("Couldn’t cancel the check-in. Try again."),
		onSettled: refresh,
	});

	const postToBluesky = usePostCheckInToBluesky();
	const active = user ? query.data?.items[0] : undefined;

	return {
		active,
		pending: start.isPending || finish.isPending || cancel.isPending,
		/** Check in first, then follow the User's Bluesky preference (ADR 0060). */
		start: async (body: StartCheckInDto) => {
			const item = await start.mutateAsync({ body }).catch(() => undefined);
			if (item?.blueskyPosting === "always") await postToBluesky(item.rkey);
			if (item?.blueskyPosting === "ask" || item?.blueskyPosting === "connect")
				client.setQueryData<BlueskyPrompt>(blueskyPromptKey(user?.did), {
					rkey: item.rkey,
					connect: item.blueskyPosting === "connect",
					step: "ask",
				});
		},
		finish: () => active && finish.mutate({ path: { rkey: active.rkey } }),
		cancel: () => active && cancel.mutate({ path: { rkey: active.rkey } }),
	};
}

export function useCheckInSuggestion(hasActiveCheckIn: boolean) {
	const { user } = useAuth();
	const client = useQueryClient();
	const completedKey = ["completed-check-in", user?.did] as const;
	const { data: completed } = useQuery<WatchingCheckInDto | null>({
		queryKey: completedKey,
		queryFn: () => null,
		enabled: false,
	});
	const { data: suggestion, isPending } = useQuery({
		queryKey: ["check-in-suggestion", user?.did, completed?.rkey],
		queryFn: () => (completed ? getCheckInSuggestion(client, completed) : null),
		enabled: !!user && !!completed && !hasActiveCheckIn,
		retry: false,
		staleTime: Infinity,
	});
	return {
		completed,
		lookingUp: !!user && !!completed && !hasActiveCheckIn && isPending,
		suggestion: user && completed && !hasActiveCheckIn ? suggestion : undefined,
		clearSuggestion: () => client.setQueryData(completedKey, null),
	};
}
