import {
	getErrorMessage,
	getHttpStatus,
	isListOrderChanged,
	isMutationCurrent,
	type ListItemRef,
	type ListMembershipDto,
	listReorderErrorMessage,
	listsControllerAddItemToListMutation,
	listsControllerCreateListMutation,
	listsControllerDeleteListMutation,
	listsControllerGetListInfiniteOptions,
	listsControllerGetListMembershipsOptions,
	listsControllerGetListMembershipsQueryKey,
	listsControllerGetListOptions,
	listsControllerGetListQueryKey,
	listsControllerGetPublicUserListQueryKey,
	listsControllerGetPublicUserListsQueryKey,
	listsControllerGetUserListsOptions,
	listsControllerGetUserListsQueryKey,
	listsControllerRemoveItemFromListMutation,
	listsControllerReorderListItemsMutation,
	listsControllerUpdateListItemNoteMutation,
	listsControllerUpdateListMutation,
	listsForItem,
	patchQueryForMutation,
	readListAddRetryOffer,
	settlePatch,
	useListAddRetry,
	withMembership,
	withWriteDeadline,
} from "@opnshelf/api";
import {
	useInfiniteQuery,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useMemo } from "react";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { posthog } from "@/lib/posthog";
import { LIST_PAGE_SIZE, usePagedList } from "@/lib/use-paged-list";

function errorMessage(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback;
}

function captureListChange(
	slug: string,
	action: "added" | "removed",
	mediaType: string,
) {
	if (slug === "watchlist") {
		posthog?.capture("watchlist_changed", { action, media_type: mediaType });
		return;
	}
	if (slug === "favorites") {
		posthog?.capture("favorite_changed", { action, media_type: mediaType });
		return;
	}
	posthog?.capture("list_item_changed", {
		action,
		media_type: mediaType,
		list_kind: "custom",
	});
}

/** Refresh the public profile list views for the current owner only. */
export function invalidatePublicListQueries(
	queryClient: ReturnType<typeof useQueryClient>,
	userDid: string | undefined,
	slug?: string,
) {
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
}

/** All of the current user's lists. */
export function useUserLists() {
	const { isAuthenticated } = useAuth();
	return useQuery({
		...listsControllerGetUserListsOptions(),
		enabled: isAuthenticated,
	});
}

/** Item sort orders supported by the list read endpoint. */
export type ListSort = "position" | "added" | "title" | "year";

/**
 * A single list with its items, page by page; `loadAll` reads the rest at once.
 * `sort` is folded into the query key so switching order refetches from page 1
 * rather than reusing stale pages.
 */
export function useList(
	slug: string,
	sort: ListSort = "position",
	loadAll = false,
) {
	const query = useInfiniteQuery({
		...listsControllerGetListInfiniteOptions({
			path: { slug },
			query: { pageSize: LIST_PAGE_SIZE, sort },
		}),
		enabled: !!slug,
		initialPageParam: 1,
		// A renamed list leaves its old slug dead, so a stale link lands here.
		// The endpoint answers 404 for that, which surfaces as `isError` and
		// leaves no page behind to dereference.
		getNextPageParam: (lastPage) =>
			lastPage.hasNextPage ? lastPage.page + 1 : undefined,
	});
	return usePagedList(
		query,
		listsControllerGetListOptions({ path: { slug }, query: { sort } }),
		loadAll,
	);
}

/** Create a list. */
export function useCreateList() {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		mutationKey: ["lists", "create"],
		...listsControllerCreateListMutation(),
		onSuccess: (_data, variables) => {
			posthog?.capture("list_created", {
				has_description: Boolean(variables.body.description?.trim()),
			});
			toast.success("List created");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
			invalidatePublicListQueries(queryClient, user?.did);
		},
		onError: (error) =>
			toast.error(errorMessage(error, "Failed to create list")),
	});
}

/** Update a list's name/description. */
export function useUpdateList() {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		mutationKey: ["lists", "update"],
		...listsControllerUpdateListMutation(),
		onSuccess: (_data, variables) => {
			toast.success("List updated");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
			queryClient.invalidateQueries({
				queryKey: listsControllerGetListQueryKey({
					path: { slug: variables.path.slug },
				}),
			});
			invalidatePublicListQueries(queryClient, user?.did, variables.path.slug);
		},
		onError: (error) =>
			toast.error(errorMessage(error, "Failed to update list")),
	});
}

/** Delete a list. */
export function useDeleteList() {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		mutationKey: ["lists", "delete"],
		...listsControllerDeleteListMutation(),
		onSuccess: (_data, variables) => {
			toast.success("List deleted");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
			invalidatePublicListQueries(queryClient, user?.did, variables.path.slug);
		},
		onError: (error) =>
			toast.error(errorMessage(error, "Failed to delete list")),
	});
}

/** Remove an item from a specific list (used on the list detail screen). */
export function useRemoveListItem(slug: string) {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		// A List's slug is what its User named it. Failure reports leave objects out.
		mutationKey: ["lists", { slug }, "removeItem"],
		...listsControllerRemoveItemFromListMutation(),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(slug, "removed", variables.path.mediaType);
			void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
				() => {},
			);
			toast.success("Removed from list");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetListQueryKey({ path: { slug } }),
			});
			queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
			invalidatePublicListQueries(queryClient, user?.did, slug);
		},
		onError: (error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			toast.error(errorMessage(error, "Failed to remove from list"));
		},
	});
}

/** Add an item to a specific list (used by the add-items sheet on the detail screen). */
export function useAddListItem(slug: string) {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		mutationKey: ["lists", { slug }, "addItem"],
		...listsControllerAddItemToListMutation(),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(slug, "added", variables.body.mediaType);
			void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
				() => {},
			);
			toast.success("Added to list");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetListQueryKey({ path: { slug } }),
			});
			queryClient.invalidateQueries({
				queryKey: listsControllerGetUserListsQueryKey(),
			});
			invalidatePublicListQueries(queryClient, user?.did, slug);
		},
		onError: (error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			toast.error(errorMessage(error, "Failed to add to list"));
		},
	});
}

export function useUpdateListItemNote() {
	const queryClient = useQueryClient();
	const { user } = useAuth();
	const toast = useToast();
	return useMutation({
		mutationKey: ["lists", "updateItemNote"],
		...listsControllerUpdateListItemNoteMutation(),
		onSuccess: async (_item, { path: { slug } }) => {
			invalidatePublicListQueries(queryClient, user?.did, slug);
			await queryClient.invalidateQueries({
				queryKey: listsControllerGetListQueryKey({ path: { slug } }),
			});
		},
		onError: (error) =>
			toast.error(
				errorMessage(
					error,
					"Couldn't update the List item note. Please try again.",
				),
			),
	});
}

/** Reorder a list's items (owner only). Body is the full ordered list of item ids. */
export function useReorderListItems(slug: string) {
	const queryClient = useQueryClient();
	const toast = useToast();
	const { user } = useAuth();
	return useMutation({
		mutationKey: ["lists", { slug }, "reorder"],
		...listsControllerReorderListItemsMutation(),
		onSuccess: () => {
			void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(
				() => {},
			);
			toast.success("Order saved");
			queryClient.invalidateQueries({
				queryKey: listsControllerGetListQueryKey({ path: { slug } }),
			});
			invalidatePublicListQueries(queryClient, user?.did, slug);
		},
		onError: (error) => {
			// The screen reloads the List and explains this one itself.
			if (!isListOrderChanged(error))
				toast.error(listReorderErrorMessage(error));
		},
	});
}

interface ListMembershipTarget {
	mediaType: "movie" | "show";
	mediaId: string;
	seasonNumber?: number;
	episodeNumber?: number;
	/** Defaults to true. See the note on NoteTarget.enabled: a poster grid mounts
	 *  one of these per card and trips the API's rate limit. */
	enabled?: boolean;
	observePendingAdds?: boolean;
}

/**
 * Which of the user's lists contain a media item, plus an optimistic toggle to
 * add/remove it. Mirrors the web `useListItemStatus` + `useListActions`: the
 * state comes from one shared memberships read for every card on screen, not a
 * request per item (ADR 0040), and a toggle patches that shared entry, rolls
 * back on error, and reconciles on settle.
 */
export function useListMembership(target: ListMembershipTarget) {
	const { isAuthenticated, user } = useAuth();
	const queryClient = useQueryClient();
	const toast = useToast();
	const retry = useListAddRetry(user?.did, target.observePendingAdds === true);

	const resolvedMediaType: ListItemRef["mediaType"] =
		target.episodeNumber != null
			? "episode"
			: target.seasonNumber != null
				? "season"
				: target.mediaType;
	const item = useMemo<ListItemRef>(
		() => ({
			mediaType: resolvedMediaType,
			mediaId: target.mediaId,
			seasonNumber: target.seasonNumber,
			episodeNumber: target.episodeNumber,
		}),
		[
			resolvedMediaType,
			target.mediaId,
			target.seasonNumber,
			target.episodeNumber,
		],
	);

	const membershipsKey = listsControllerGetListMembershipsQueryKey();
	const userListsKey = listsControllerGetUserListsQueryKey();
	const enabled =
		isAuthenticated && !!target.mediaId && target.enabled !== false;

	const membershipsQuery = useQuery({
		...listsControllerGetListMembershipsOptions(),
		enabled,
	});
	const userListsQuery = useQuery({
		...listsControllerGetUserListsOptions(),
		enabled,
	});

	const memberships = useMemo(
		() =>
			membershipsQuery.data && userListsQuery.data
				? listsForItem(membershipsQuery.data, userListsQuery.data, item)
				: [],
		[membershipsQuery.data, userListsQuery.data, item],
	);

	const listName = (slug: string) =>
		memberships.find((l) => l.listSlug === slug)?.listName ?? "list";

	const patchMembership = (
		variables: { path: { slug: string } },
		isInList: boolean,
	) =>
		// The key does not name the User. Signing out clears every mutation, and one
		// that was cleared no longer patches. A restore only undoes its own patch,
		// never memberships that were read since.
		patchQueryForMutation<ListMembershipDto[]>(
			queryClient,
			membershipsKey,
			variables,
			(memberships) => {
				const listId = userListsQuery.data?.find(
					(l) => l.slug === variables.path.slug,
				)?.id;
				return listId
					? withMembership(memberships, item, listId, isInList)
					: memberships;
			},
		);

	const settle = (variables: { path: { slug: string } }) => {
		const { slug } = variables.path;
		// Memberships are read again after the last overlapping change. A read
		// before that answers without the others and takes them off the screen.
		settlePatch(queryClient, membershipsKey, variables);
		queryClient.invalidateQueries({ queryKey: userListsKey });
		// The List screen can sit below this one, still loading its items.
		queryClient.invalidateQueries({
			queryKey: listsControllerGetListQueryKey({ path: { slug } }),
		});
		invalidatePublicListQueries(queryClient, user?.did, slug);
	};

	const pendingRetry = (slug: string) =>
		retry.rows.find(
			(row) =>
				row.slug === slug &&
				row.mediaId === target.mediaId &&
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
	const addMutation = useMutation({
		mutationKey: ["lists", "addItem", resolvedMediaType, target.mediaId],
		...withWriteDeadline(listsControllerAddItemToListMutation()),
		onMutate: (variables) => patchMembership(variables, true),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(variables.path.slug, "added", resolvedMediaType);
			toast.success(`Added to ${listName(variables.path.slug)}`);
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
						onPress: () => {
							// The message can outlive the session it was shown in.
							if (!isMutationCurrent(queryClient, variables)) return;
							void (async () => {
								try {
									const outcome = await retry.accept({
										path: { slug },
										body: { mediaType, mediaId: targetId, token: offer.token },
									});
									if (outcome === "signed-out") return;
									toast.show("Add queued. It is not saved yet.", "success", {
										action: {
											label: "Cancel",
											onPress: () => {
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
				getHttpStatus(error) === 429
					? getErrorMessage(error, "Failed to add to list")
					: errorMessage(error, "Failed to add to list"),
			);
		},
		onSettled: (_data, _error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			settle(variables);
		},
	});

	const removeMutation = useMutation({
		mutationKey: ["lists", "removeItem", resolvedMediaType, target.mediaId],
		...withWriteDeadline(listsControllerRemoveItemFromListMutation()),
		onMutate: (variables) => patchMembership(variables, false),
		onSuccess: (_data, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			captureListChange(variables.path.slug, "removed", resolvedMediaType);
			toast.success(`Removed from ${listName(variables.path.slug)}`);
		},
		onError: (error, variables, context) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			context?.restore();
			toast.error(errorMessage(error, "Failed to remove from list"));
		},
		onSettled: (_data, _error, variables) => {
			if (!isMutationCurrent(queryClient, variables)) return;
			settle(variables);
		},
	});

	const toggle = (slug: string, isInList: boolean) => {
		if (!isAuthenticated) return;
		void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
		if (isInList) {
			removeMutation.mutate({
				path: { slug, mediaType: resolvedMediaType, mediaId: target.mediaId },
				query: {
					seasonNumber: target.seasonNumber,
					episodeNumber: target.episodeNumber,
				},
			});
		} else {
			addMutation.mutate({
				path: { slug },
				body: {
					offerRetry: true,
					mediaType: resolvedMediaType,
					mediaId: target.mediaId,
					seasonNumber: target.seasonNumber,
					episodeNumber: target.episodeNumber,
				},
			});
		}
	};

	const isKnown = !!membershipsQuery.data && !!userListsQuery.data;
	const isLoadError =
		(membershipsQuery.isError && !membershipsQuery.data) ||
		(userListsQuery.isError && !userListsQuery.data);

	return {
		memberships,
		/** Still waiting for a first answer. A failed read wins, so that it can be
		 *  tried again while the other one is still running. */
		isLoading: enabled && !isKnown && !isLoadError,
		/** A read failed with nothing loaded, so empty `memberships` says nothing
		 *  about whether the user has Lists. */
		isLoadError,
		/** Whether both reads have answered. Until then `memberships` is empty
		 *  either way, and a toggle would guess which way to go. */
		isKnown,
		refetch: () => {
			if (membershipsQuery.isError) void membershipsQuery.refetch();
			if (userListsQuery.isError) void userListsQuery.refetch();
		},
		toggle,
		isPending: addMutation.isPending || removeMutation.isPending,
		pendingRetry,
		cancelPendingAdd,
	};
}
