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
import { Alert, Linking } from "react-native";
import { usePermissionRequest } from "@/components/settings/permission-request";
import { useDialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { beginHandoff } from "@/lib/auth-handoff";
import {
	cachedCompletionProgress,
	celebrateWatchCompletion,
} from "@/lib/watch-completion";

/** Posts a running check-in to Bluesky. A failure offers a retry in the toast. */
function usePostCheckInToBluesky() {
	const toast = useToast();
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
					onPress: () => void Linking.openURL(result.url as string),
				},
			});
		} else if (result.status === "failed") {
			toast.error("Couldn't post to Bluesky", {
				action: { label: "Retry", onPress: () => void postToBluesky(rkey) },
			});
		} else {
			toast.error("Not posted to Bluesky. This check-in can’t be posted.");
		}
	};
	return postToBluesky;
}

export function useWatchingCheckIn(poll = false, enabled = true) {
	const { user, runAuthorizationUrl } = useAuth();
	const toast = useToast();
	const requestPermission = usePermissionRequest();
	const { showDialog } = useDialog();
	const client = useQueryClient();
	const queryKey = [...checkInsControllerOwnQueryKey(), user?.did] as const;
	const completedKey = ["completed-check-in", user?.did] as const;

	const clearSuggestion = () => client.setQueryData(completedKey, null);
	const updateWatches = (item: WatchingCheckInDto) => {
		const { rkey, seasonNumber, episodeNumber, mediaId, userDid } = item;
		const before = cachedCompletionProgress(client, mediaId, userDid);
		void invalidateWatchActivityQueries(client);
		if (seasonNumber == null || episodeNumber == null || !before) return;
		void showsControllerGetShowWatchHistory({
			path: { userDid, showId: mediaId },
		})
			.then(({ data }) => {
				// The Watch has the check-in's key. A cancelled check-in has no Watch.
				if (data?.some((entry) => entry.rkey === rkey)) {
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
	const savePreference = useMutation({
		...checkInsControllerAnswerBlueskyPromptMutation(),
		mutationKey: ["check-in", "bluesky-prompt"],
	});
	const answerBlueskyPrompt = async (rkey: string, post: boolean) => {
		let saved: boolean;
		try {
			({ saved } = await savePreference.mutateAsync({
				path: { rkey },
				body: { post },
			}));
		} catch {
			toast.error("Couldn’t save your choice. We’ll ask again next time.");
			return;
		}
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
	const permission = useMutation({
		...authControllerPermissionsMutation(),
		mutationKey: ["auth", "permissions", "change"],
	});
	// Nothing is saved until Bluesky is connected.
	const connectAndPost = async (rkey: string) => {
		if (!(await requestPermission("bluesky"))) return;
		try {
			const codeChallenge = (await beginHandoff()) ?? undefined;
			const { authorizationUrl } = await permission.mutateAsync({
				body: {
					integration: "bluesky",
					action: "connect",
					platform: "mobile",
					codeChallenge,
				},
			});
			if (!(await runAuthorizationUrl(authorizationUrl))) return;
		} catch {
			toast.error("Bluesky wasn’t connected, so nothing was posted.");
			return;
		}
		await answerBlueskyPrompt(rkey, true);
	};
	const askToPostCheckIns = (rkey: string, connect: boolean) =>
		showDialog({
			title: "Post check-ins to Bluesky?",
			description:
				"Opnshelf can post to Bluesky each time you start watching something, starting with this check-in. You can change this in Settings.",
			actions: [
				{
					label: "Don’t post",
					variant: "ghost",
					onPress: () => void answerBlueskyPrompt(rkey, false),
				},
				{
					label: "Always post",
					variant: "default",
					// Permission presents another app dialog. On iOS wait until
					// the question's native presentation has finished dismissing.
					onDismiss: () =>
						void (connect
							? connectAndPost(rkey)
							: answerBlueskyPrompt(rkey, true)),
				},
			],
		});
	const active = user ? query.data?.items[0] : undefined;

	return {
		active,
		pending: start.isPending || finish.isPending || cancel.isPending,
		/** Check in first, then follow the User's Bluesky preference (ADR 0060). */
		start: async (body: StartCheckInDto) => {
			const item = await start.mutateAsync({ body }).catch(() => undefined);
			if (item?.blueskyPosting === "always") await postToBluesky(item.rkey);
			if (item?.blueskyPosting === "ask" || item?.blueskyPosting === "connect")
				askToPostCheckIns(item.rkey, item.blueskyPosting === "connect");
		},
		finish: () => active && finish.mutate({ path: { rkey: active.rkey } }),
		cancel: () => active && cancel.mutate({ path: { rkey: active.rkey } }),
	};
}

export function confirmWatchingCheckIn(
	target: StartCheckInDto,
	checkIn: ReturnType<typeof useWatchingCheckIn>,
) {
	const { active, start } = checkIn;
	if (!active) {
		void start(target);
		return;
	}
	Alert.alert(
		"Replace your check-in?",
		`Stop watching ${active.title} and start this title?`,
		[
			{ text: "Keep watching", style: "cancel" },
			{
				text: "Replace check-in",
				onPress: () => void start({ ...target, replaceId: active.rkey }),
			},
		],
	);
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
