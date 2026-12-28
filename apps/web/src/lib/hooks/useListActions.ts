import {
	getErrorMessage,
	getHttpStatus,
	isMutationCurrent,
	type ListMembershipDto,
	type ListSummaryDto,
	listsControllerAddItemToListMutation,
	listsControllerGetPublicUserListQueryKey,
	listsControllerGetPublicUserListsQueryKey,
	listsControllerGetUserListsQueryKey,
	listsControllerRemoveItemFromListMutation,
	patchQueryForMutation,
	readListAddRetryOffer,
	settlePatch,
	useListAddRetry,
	withWriteDeadline,
} from "@opnshelf/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { posthog } from "#/integrations/posthog/provider";
import { useAuth } from "#/lib/auth-context";
import {
	type ListItemRef,
	listMembershipsKey,
	withMembership,
} from "./list-memberships";

interface UseListActionsOptions {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	observePendingAdds?: boolean;
}

function captureListChange(
	slug: string,
	action: "added" | "removed",
	mediaType: string,
) {
	if (slug === "watchlist") {
		posthog.capture("watchlist_changed", { action, media_type: mediaType });
		return;
	}
	if (slug === "favorites") {
		posthog.capture("favorite_changed", { action, media_type: mediaType });
		return;
	}
	posthog.capture("list_item_changed", {
		action,
		media_type: mediaType,
		list_kind: "custom",
	});
}

export function useListActions({
	mediaType,
	mediaId,
	seasonNumber,
	episodeNumber,
	observePendingAdds = false,
}: UseListActionsOptions) {
	const resolvedMediaType: ListItemRef["mediaType"] =
		episodeNumber != null
			? "episode"
			: seasonNumber != null
				? "season"
				: mediaType;

	const { isAuthenticated, user } = useAuth();
	const queryClient = useQueryClient();
	const retry = useListAddRetry(user?.did, observePendingAdds);
	const [activeListAction, setActiveListAction] = useState<string | null>(null);

	const membershipsKey = listMembershipsKey();
	const userListsKey = listsControllerGetUserListsQueryKey();
	const item = {
		mediaType: resolvedMediaType,
		mediaId,
		seasonNumber,
		episodeNumber,
	};

	// Every card reads the one memberships cache, so an add or remove shows on
	// every poster of this item at once, then settles with a refetch.
	const applyOptimistic = (
		variables: { path: { slug: string } },
		isInList: boolean,
	) =>
		// The key does not name the User. Signing out clears every mutation, and one
		// that was cleared no longer patches. Another tab can change the User without
		// that, so the patch and its restore also leave newer memberships alone.
		patchQueryForMutation<ListMembershipDto[]>(
			queryClient,
			membershipsKey,
			variables,
			(memberships) => {
				const listId = queryClient
					.getQueryData<ListSummaryDto[]>(userListsKey)
					?.find((list) => list.slug === variables.path.slug)?.id;
				return listId
					? withMembership(memberships, item, listId, isInList)
					: memberships;
			},
		);

	// The profile pages read from the PUBLIC list queries, which are keyed by the
	// owner's did and are separate from the authenticated `getUserLists` cache.
	// Invalidate them too so profile list views refresh after add/remove.
	const invalidatePublicLists = (slug?: string) => {
		const userDid = user?.did;
		if (!userDid) return;
		queryClient.invalidateQueries({
			queryKey: listsControllerGetPublicUserListsQueryKey({
				path: { userDid },
			}),
		});
		if (slug) {
			queryClient.invalidateQueries({
				queryKey: listsControllerGetPublicUserListQueryKey({
					path: { userDid, slug },
				}),
			});
		}
	};

	const pendingRetry = (slug: string) =>
		retry.rows.find(
			(row) =>
				row.slug === slug &&
				row.mediaId === mediaId &&
				row.mediaType === resolvedMediaType,
		);
	const cancelRetry = async (
		slug: string,
		token: string,
		mediaType: "movie" | "show",
		targetId: string,
	) => {
		try {
			const outcome = await retry.cancel({
				path: { slug },
				body: { mediaType, mediaId: targetId, token },
			});
			if (outcome === "signed-out") return;
			toast.success("Pending add cancelled");
		} catch (error) {
			toast.error(getErrorMessage(error, "Could not cancel the pending add"));
		}
	};
	const cancelPendingAdd = (slug: string) => {
		const pending = pendingRetry(slug);
		if (pending?.status === "queued")
			void cancelRetry(slug, pending.token, pending.mediaType, pending.mediaId);
	};

	// Signing out clears a running change. Its outcome is then no news for
	// whoever uses the app next, so every callback stops there.
	const addToListMutation = useMutation({
		mutationKey: ["lists", "addItem", resolvedMediaType, mediaId],
		...withWriteDeadline(listsControllerAddItemToListMutation()),
		onMutate: (variables) => applyOptimistic(variables, true),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(variables.path.slug, "added", resolvedMediaType);
			toast.success("Added to list");
		},
		onError: (error, variables, context) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			context?.restore();
			const offer = readListAddRetryOffer(error);
			const { slug } = variables.path;
			const { mediaType, mediaId: targetId } = variables.body;
			if (offer && (mediaType === "movie" || mediaType === "show")) {
				toast.error("Repository write limit reached", {
					action: {
						label: "Try later",
						onClick: () => {
							// The message can outlive the session it was shown in.
							if (!isMutationCurrent(queryClient, variables)) return;
							void (async () => {
								try {
									const outcome = await retry.accept({
										path: { slug },
										body: { mediaType, mediaId: targetId, token: offer.token },
									});
									if (outcome === "signed-out") return;
									toast("Add queued. It is not saved yet.", {
										action: {
											label: "Cancel",
											onClick: () => {
												if (!isMutationCurrent(queryClient, variables)) return;
												void cancelRetry(
													slug,
													offer.token,
													mediaType,
													targetId,
												);
											},
										},
									});
								} catch (e) {
									toast.error(getErrorMessage(e, "Could not queue the add"));
								}
							})();
						},
					},
				});
				return;
			}
			toast.error(
				getHttpStatus(error) === 429 || error instanceof Error
					? getErrorMessage(error, "Failed to add to list")
					: "Failed to add to list",
			);
		},
		onSettled: (_data, _error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			// Memberships are read again after the last overlapping change. A read
			// before that answers without the others and takes them off the screen.
			settlePatch(queryClient, membershipsKey, variables);
			queryClient.invalidateQueries({ queryKey: userListsKey });
			invalidatePublicLists(variables.path.slug);
		},
	});

	const removeFromListMutation = useMutation({
		mutationKey: ["lists", "removeItem", resolvedMediaType, mediaId],
		...withWriteDeadline(listsControllerRemoveItemFromListMutation()),
		onMutate: (variables) => applyOptimistic(variables, false),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(variables.path.slug, "removed", resolvedMediaType);
			toast.success("Removed from list");
		},
		onError: (error, variables, context) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			context?.restore();
			toast.error(
				error instanceof Error ? error.message : "Failed to remove from list",
			);
		},
		onSettled: (_data, _error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			settlePatch(queryClient, membershipsKey, variables);
			queryClient.invalidateQueries({ queryKey: userListsKey });
			invalidatePublicLists(variables.path.slug);
		},
	});

	const toggleWatchlist = (isInWatchlist: boolean) => {
		if (!isAuthenticated) return;
		setActiveListAction("watchlist");
		const onDone = () => setActiveListAction(null);
		if (isInWatchlist) {
			removeFromListMutation.mutate(
				{
					path: { slug: "watchlist", mediaType: resolvedMediaType, mediaId },
					query: { seasonNumber, episodeNumber },
				},
				{ onSettled: onDone },
			);
		} else {
			addToListMutation.mutate(
				{
					path: { slug: "watchlist" },
					body: {
						offerRetry: true,
						mediaType: resolvedMediaType,
						mediaId,
						seasonNumber,
						episodeNumber,
					},
				},
				{ onSettled: onDone },
			);
		}
	};

	const toggleFavorites = (isInFavorites: boolean) => {
		if (!isAuthenticated) return;
		setActiveListAction("favorites");
		const onDone = () => setActiveListAction(null);
		if (isInFavorites) {
			removeFromListMutation.mutate(
				{
					path: { slug: "favorites", mediaType: resolvedMediaType, mediaId },
					query: { seasonNumber, episodeNumber },
				},
				{ onSettled: onDone },
			);
		} else {
			addToListMutation.mutate(
				{
					path: { slug: "favorites" },
					body: {
						offerRetry: true,
						mediaType: resolvedMediaType,
						mediaId,
						seasonNumber,
						episodeNumber,
					},
				},
				{ onSettled: onDone },
			);
		}
	};

	const addToList = (slug: string) => {
		if (!isAuthenticated) return;
		addToListMutation.mutate({
			path: { slug },
			body: {
				offerRetry: true,
				mediaType: resolvedMediaType,
				mediaId,
				seasonNumber,
				episodeNumber,
			},
		});
	};

	const removeFromList = (slug: string) => {
		if (!isAuthenticated) return;
		removeFromListMutation.mutate({
			path: { slug, mediaType: resolvedMediaType, mediaId },
			query: { seasonNumber, episodeNumber },
		});
	};

	const isPending =
		addToListMutation.isPending || removeFromListMutation.isPending;

	return {
		toggleWatchlist,
		toggleFavorites,
		addToList,
		removeFromList,
		activeListAction,
		isPending,
		pendingRetry,
		cancelPendingAdd,
	};
}
