import {
	type EpisodeHistoryItemDto,
	invalidateWatchActivityQueries,
	type MovieWatchCountDto,
	moviesControllerDeleteWatchHistoryEntryMutation,
	moviesControllerGetMovieWatchHistoryQueryKey,
	moviesControllerGetUserMovieWatchCountsQueryKey,
	moviesControllerMarkWatchedMutation,
	moviesControllerUnmarkWatchedMutation,
	moviesControllerUpdateMovieWatchDateMutation,
	showsControllerDeleteEpisodeWatchHistoryEntryMutation,
	showsControllerGetShowWatchHistoryQueryKey,
	showsControllerMarkSeasonWatchedMutation,
	showsControllerMarkShowWatchedMutation,
	showsControllerMarkWatchedMutation,
	showsControllerUnmarkWatchedMutation,
	showsControllerUpdateEpisodeWatchDateMutation,
	type WatchHistoryItemDto,
	withMovieWatch,
	withoutMovieWatches,
} from "@opnshelf/api";
import { nowIso, nowMs } from "@opnshelf/api/time";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useDialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth-context";
import { posthog } from "@/lib/posthog";
import {
	cachedCompletionProgress,
	celebrateWatchCompletion,
} from "@/lib/watch-completion";
import { insertWatchEntry, optimisticWatchDate } from "@/lib/watch-date";
import { fetchWholeShowWatch } from "@/lib/whole-show-watch-logging";
import { requestWidgetUpdate } from "../../modules/widget-bridge";

// Warn before bulk-logging this many episodes — that volume can exhaust a
// user's hourly PDS write budget and fail partway (see ADR-0009).
const BULK_WATCH_WARN_THRESHOLD = 200;

// Toast the outcome of a bulk mark from the { count, requested } the backend
// returns: total failure → error, partial → informative success, else full.
function toastBulkResult(
	toast: { success: (m: string) => void; error: (m: string) => void },
	data: { count: number; requested: number },
	fullSuccess: string,
) {
	if (data.count === 0) {
		toast.error("Nothing added — rate limit hit. Try again later.");
	} else if (data.count < data.requested) {
		toast.success(
			`Added ${data.count} of ${data.requested} — rate limit hit, try the rest later.`,
		);
	} else {
		toast.success(fullSuccess);
	}
}

interface WatchActionsMovieOptions {
	mediaType: "movie";
	movieId: string;
}

interface WatchActionsShowOptions {
	mediaType: "show";
	showId: string;
}

type UseWatchActionsOptions =
	| WatchActionsMovieOptions
	| WatchActionsShowOptions;

function errorMessage(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback;
}

function captureWatchLogged(
	mediaType: "movie" | "show",
	watchScope: "movie" | "episode" | "season" | "show",
	watchedAt?: string | null,
	itemsLogged?: number,
) {
	if (itemsLogged === 0) return;
	posthog?.capture("watch_logged", {
		media_type: mediaType,
		watch_scope: watchScope,
		source: "mobile",
		date_kind:
			watchedAt === null ? "undated" : watchedAt ? "specified" : "current",
		...(itemsLogged === undefined ? {} : { items_logged: itemsLogged }),
	});
}

/**
 * Tracking mutations for a movie or show with optimistic cache updates.
 *
 * Optimistic strategy:
 * - Movies: optimistically push/remove the movie in the tracked-movies list and
 *   prepend/clear the per-movie watch-history list so the detail UI flips state
 *   immediately. Snapshot both, roll both back on error, invalidate every
 *   watch-activity query on settle.
 * - Shows: optimistically push/remove the (season, episode) entry in the show
 *   watch-history list. Show/season marks invalidate on settle (they touch many
 *   episodes server-side, so a full refetch is the safe reconciliation).
 *
 * Every mutation carries an explicit array-based `mutationKey`.
 */
export function useWatchActions(options: UseWatchActionsOptions) {
	const { showDialog } = useDialog();
	const { isAuthenticated, user } = useAuth();
	const userDid = user?.did ?? "";
	const queryClient = useQueryClient();
	const toast = useToast();

	const haptic = (style: Haptics.ImpactFeedbackStyle) => {
		void Haptics.impactAsync(style).catch(() => {});
	};

	// Every watch mutation changes the same set of derived data: the shelf, the
	// activity summary, up next, the tracked-movie/show lists and the profile
	// stats behind the dashboard bar chart. One shared invalidation keeps them
	// all in sync instead of each mutation listing its own subset.
	const invalidateActivity = () => {
		invalidateWatchActivityQueries(queryClient);
		// Refresh the Home-Screen Widget immediately rather than leaving it on
		// the 30-minute periodic tick. Fires on settle (success and error), so
		// the widget always converges to server truth after any watch mutation.
		requestWidgetUpdate();
	};

	// --- Movie keys ---
	const movieId = options.mediaType === "movie" ? options.movieId : "";
	const userMoviesKey = moviesControllerGetUserMovieWatchCountsQueryKey({
		path: { userDid },
	});
	const movieHistoryKey = moviesControllerGetMovieWatchHistoryQueryKey({
		path: { userDid, movieId },
	});

	const showId = options.mediaType === "show" ? options.showId : "";
	const updateMovieDate = useMutation({
		mutationKey: ["movies", movieId, "updateWatchDate"],
		...moviesControllerUpdateMovieWatchDateMutation(),
		onSuccess: () => {
			toast.success("Watch date updated");
		},
		onError: () => {
			toast.error("Couldn't update the Watch date. Please try again.");
		},
		onSettled: invalidateActivity,
	});
	const updateEpisodeDate = useMutation({
		mutationKey: ["shows", showId, "updateWatchDate"],
		...showsControllerUpdateEpisodeWatchDateMutation(),
		onSuccess: () => {
			toast.success("Watch date updated");
		},
		onError: () => {
			toast.error("Couldn't update the Watch date. Please try again.");
		},
		onSettled: invalidateActivity,
	});

	const markMovie = useMutation({
		mutationKey: ["movies", movieId, "markWatched"],
		...moviesControllerMarkWatchedMutation(),
		onMutate: async (variables) => {
			await Promise.all([
				queryClient.cancelQueries({ queryKey: userMoviesKey }),
				queryClient.cancelQueries({ queryKey: movieHistoryKey }),
			]);
			const prevUserMovies =
				queryClient.getQueryData<MovieWatchCountDto[]>(userMoviesKey);
			const prevHistory =
				queryClient.getQueryData<WatchHistoryItemDto[]>(movieHistoryKey);

			const watchedDate = optimisticWatchDate(
				variables.body.watchedAt,
				nowIso(),
			);
			// Only patch a history list that has actually been fetched. Seeding
			// one from nothing would cache a one-entry "history", and onError
			// cannot roll that back — it restores only a defined snapshot.
			if (prevHistory !== undefined) {
				queryClient.setQueryData<WatchHistoryItemDto[]>(
					movieHistoryKey,
					(old) =>
						insertWatchEntry(old ?? [], {
							id: `optimistic-${nowMs()}`,
							rkey: "",
							watchedDate,
						}),
				);
			}
			queryClient.setQueryData<MovieWatchCountDto[]>(userMoviesKey, (old) =>
				Array.isArray(old) ? withMovieWatch(old, movieId) : old,
			);
			return { prevUserMovies, prevHistory };
		},
		onError: (error, _vars, context) => {
			if (context?.prevUserMovies !== undefined) {
				queryClient.setQueryData(userMoviesKey, context.prevUserMovies);
			}
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(movieHistoryKey, context.prevHistory);
			}
			toast.error(errorMessage(error, "Failed to add to shelf"));
		},
		onSuccess: (_data, variables) => {
			captureWatchLogged("movie", "movie", variables.body.watchedAt);
			haptic(Haptics.ImpactFeedbackStyle.Medium);
			toast.success("Added to shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const unmarkMovie = useMutation({
		mutationKey: ["movies", movieId, "unmarkWatched"],
		...moviesControllerUnmarkWatchedMutation(),
		onMutate: async () => {
			await Promise.all([
				queryClient.cancelQueries({ queryKey: userMoviesKey }),
				queryClient.cancelQueries({ queryKey: movieHistoryKey }),
			]);
			const prevUserMovies =
				queryClient.getQueryData<MovieWatchCountDto[]>(userMoviesKey);
			const prevHistory =
				queryClient.getQueryData<WatchHistoryItemDto[]>(movieHistoryKey);

			queryClient.setQueryData<WatchHistoryItemDto[]>(movieHistoryKey, []);
			queryClient.setQueryData<MovieWatchCountDto[]>(userMoviesKey, (old) =>
				Array.isArray(old) ? withoutMovieWatches(old, movieId) : old,
			);
			return { prevUserMovies, prevHistory };
		},
		onError: (error, _vars, context) => {
			if (context?.prevUserMovies !== undefined) {
				queryClient.setQueryData(userMoviesKey, context.prevUserMovies);
			}
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(movieHistoryKey, context.prevHistory);
			}
			toast.error(errorMessage(error, "Failed to remove from shelf"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Removed from shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const deleteMovieEntry = useMutation({
		mutationKey: ["movies", movieId, "deleteWatchHistoryEntry"],
		...moviesControllerDeleteWatchHistoryEntryMutation(),
		onMutate: async (variables) => {
			await Promise.all([
				queryClient.cancelQueries({ queryKey: movieHistoryKey }),
				queryClient.cancelQueries({ queryKey: userMoviesKey }),
			]);
			const prevHistory =
				queryClient.getQueryData<WatchHistoryItemDto[]>(movieHistoryKey);
			const prevUserMovies =
				queryClient.getQueryData<MovieWatchCountDto[]>(userMoviesKey);
			const id = variables.path?.trackedMovieId;
			const next = (prevHistory ?? []).filter((e) => e.id !== id);
			queryClient.setQueryData<WatchHistoryItemDto[]>(movieHistoryKey, next);
			// One Watch fewer; the last one removed takes the movie off the shelf.
			queryClient.setQueryData<MovieWatchCountDto[]>(userMoviesKey, (old) =>
				Array.isArray(old)
					? withoutMovieWatches(old, movieId).concat(
							old
								.filter((m) => m.movieId === movieId && m.watchCount > 1)
								.map((m) => ({ ...m, watchCount: m.watchCount - 1 })),
						)
					: old,
			);
			return { prevHistory, prevUserMovies };
		},
		onError: (error, _vars, context) => {
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(movieHistoryKey, context.prevHistory);
			}
			if (context?.prevUserMovies !== undefined) {
				queryClient.setQueryData(userMoviesKey, context.prevUserMovies);
			}
			toast.error(errorMessage(error, "Failed to delete watch"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Watch deleted");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	// --- Show keys ---
	const showHistoryKey = showsControllerGetShowWatchHistoryQueryKey({
		path: { userDid, showId },
	});

	const markEpisode = useMutation({
		mutationKey: ["shows", showId, "episodes", "markWatched"],
		...showsControllerMarkWatchedMutation(),
		onMutate: async (variables) => {
			const completionBefore = cachedCompletionProgress(
				queryClient,
				showId,
				userDid,
			);
			await queryClient.cancelQueries({ queryKey: showHistoryKey });
			const prevHistory =
				queryClient.getQueryData<EpisodeHistoryItemDto[]>(showHistoryKey);
			const { seasonNumber, episodeNumber, watchedAt } = variables.body;
			const watchedDate = optimisticWatchDate(watchedAt, nowIso());
			// Only patch an already-fetched history list; see the movie branch.
			if (prevHistory !== undefined) {
				queryClient.setQueryData<EpisodeHistoryItemDto[]>(
					showHistoryKey,
					(old) =>
						insertWatchEntry(old ?? [], {
							episodeNumber,
							id: `optimistic-${nowMs()}`,
							rkey: "",
							seasonNumber,
							watchedDate,
						}),
				);
			}
			return { prevHistory, completionBefore };
		},
		onError: (error, _vars, context) => {
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(showHistoryKey, context.prevHistory);
			}
			toast.error(errorMessage(error, "Failed to add episode to shelf"));
		},
		onSuccess: (_data, variables, context) => {
			void celebrateWatchCompletion(
				context?.completionBefore,
				variables.body.seasonNumber,
			);
			captureWatchLogged("show", "episode", variables.body.watchedAt);
			haptic(Haptics.ImpactFeedbackStyle.Medium);
			toast.success("Episode added to shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const unmarkEpisode = useMutation({
		mutationKey: ["shows", showId, "episodes", "unmarkWatched"],
		...showsControllerUnmarkWatchedMutation(),
		onMutate: async (variables) => {
			await queryClient.cancelQueries({ queryKey: showHistoryKey });
			const prevHistory =
				queryClient.getQueryData<EpisodeHistoryItemDto[]>(showHistoryKey);
			const seasonNumber = variables.query?.seasonNumber as number | undefined;
			const episodeNumber = variables.query?.episodeNumber as
				| number
				| undefined;
			queryClient.setQueryData<EpisodeHistoryItemDto[]>(
				showHistoryKey,
				(old) =>
					Array.isArray(old)
						? old.filter(
								(ep) =>
									!(
										ep.seasonNumber === seasonNumber &&
										ep.episodeNumber === episodeNumber
									),
							)
						: old,
			);
			return { prevHistory };
		},
		onError: (error, _vars, context) => {
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(showHistoryKey, context.prevHistory);
			}
			toast.error(errorMessage(error, "Failed to remove episode"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Episode removed from shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const deleteEpisodeEntry = useMutation({
		mutationKey: ["shows", showId, "episodes", "deleteWatchHistoryEntry"],
		...showsControllerDeleteEpisodeWatchHistoryEntryMutation(),
		onMutate: async (variables) => {
			await queryClient.cancelQueries({ queryKey: showHistoryKey });
			const prevHistory =
				queryClient.getQueryData<EpisodeHistoryItemDto[]>(showHistoryKey);
			const id = variables.path?.trackedEpisodeId;
			queryClient.setQueryData<EpisodeHistoryItemDto[]>(
				showHistoryKey,
				(old) => (Array.isArray(old) ? old.filter((e) => e.id !== id) : old),
			);
			return { prevHistory };
		},
		onError: (error, _vars, context) => {
			if (context?.prevHistory !== undefined) {
				queryClient.setQueryData(showHistoryKey, context.prevHistory);
			}
			toast.error(errorMessage(error, "Failed to delete watch"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Watch deleted");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const markShow = useMutation({
		mutationKey: ["shows", showId, "markShowWatched"],
		...showsControllerMarkShowWatchedMutation({ fetch: fetchWholeShowWatch }),
		onMutate: () => ({
			completionBefore: cachedCompletionProgress(queryClient, showId, userDid),
		}),
		onError: (error) => {
			toast.error(errorMessage(error, "Failed to add show to shelf"));
		},
		onSuccess: (data, variables, context) => {
			if (data.count > 0 && data.count === data.requested) {
				void celebrateWatchCompletion(context?.completionBefore);
			}
			captureWatchLogged("show", "show", variables.body.watchedAt, data.count);
			haptic(Haptics.ImpactFeedbackStyle.Medium);
			toastBulkResult(toast, data, "Added to shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const markSeason = useMutation({
		mutationKey: ["shows", showId, "markSeasonWatched"],
		...showsControllerMarkSeasonWatchedMutation(),
		onMutate: () => ({
			completionBefore: cachedCompletionProgress(queryClient, showId, userDid),
		}),
		onError: (error) => {
			toast.error(errorMessage(error, "Failed to add season to shelf"));
		},
		onSuccess: (data, variables, context) => {
			if (data.count > 0 && data.count === data.requested) {
				void celebrateWatchCompletion(
					context?.completionBefore,
					variables.body.seasonNumber,
				);
			}
			captureWatchLogged(
				"show",
				"season",
				variables.body.watchedAt,
				data.count,
			);
			haptic(Haptics.ImpactFeedbackStyle.Medium);
			toastBulkResult(toast, data, "Season added to shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const unmarkShow = useMutation({
		mutationKey: ["shows", showId, "unmarkShowWatched"],
		...showsControllerUnmarkWatchedMutation(),
		onError: (error) => {
			toast.error(errorMessage(error, "Failed to remove show"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Removed from shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	const unmarkSeason = useMutation({
		mutationKey: ["shows", showId, "unmarkSeasonWatched"],
		...showsControllerUnmarkWatchedMutation(),
		onError: (error) => {
			toast.error(errorMessage(error, "Failed to remove season"));
		},
		onSuccess: () => {
			haptic(Haptics.ImpactFeedbackStyle.Light);
			toast.success("Season removed from shelf");
		},
		onSettled: () => {
			invalidateActivity();
		},
	});

	// --- Handlers ---
	const markMovieWatched = (watchedAt?: string | null) => {
		if (!isAuthenticated || options.mediaType !== "movie") return;
		markMovie.mutate({ body: { movieId: options.movieId, watchedAt } });
	};

	const unmarkMovieWatched = () => {
		if (!isAuthenticated || options.mediaType !== "movie") return;
		unmarkMovie.mutate({
			path: { movieId: options.movieId },
			query: { mode: "all" },
		});
	};

	const markEpisodeWatched = (
		seasonNumber: number,
		episodeNumber: number,
		watchedAt?: string | null,
	) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		markEpisode.mutate({
			body: { showId: options.showId, seasonNumber, episodeNumber, watchedAt },
		});
	};

	const unmarkEpisodeWatched = (
		seasonNumber: number,
		episodeNumber: number,
		mode: "latest" | "all" = "all",
	) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		unmarkEpisode.mutate({
			path: { showId: options.showId },
			query: { seasonNumber, episodeNumber, mode },
		});
	};

	const markShowWatched = (
		watchedAt?: string | null,
		episodeCount?: number,
	) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		const showId = options.showId;
		const run = () => markShow.mutate({ body: { showId, watchedAt } });
		if (
			episodeCount !== undefined &&
			episodeCount > BULK_WATCH_WARN_THRESHOLD
		) {
			showDialog({
				title: "Log all episodes?",
				description: `This show has ${episodeCount} episodes. Logging them all may hit your server's rate limit and fail partway.`,
				actions: [{ label: "Cancel" }, { label: "Continue", onPress: run }],
			});
			return;
		}
		run();
	};

	const unmarkShowWatched = () => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		unmarkShow.mutate({
			path: { showId: options.showId },
			query: { mode: "all" },
		});
	};

	const markSeasonWatched = (
		seasonNumber: number,
		watchedAt?: string | null,
		episodeCount?: number,
	) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		const showId = options.showId;
		const run = () =>
			markSeason.mutate({ body: { showId, seasonNumber, watchedAt } });
		if (
			episodeCount !== undefined &&
			episodeCount > BULK_WATCH_WARN_THRESHOLD
		) {
			showDialog({
				title: "Log all episodes?",
				description: `This season has ${episodeCount} episodes. Logging them all may hit your server's rate limit and fail partway.`,
				actions: [{ label: "Cancel" }, { label: "Continue", onPress: run }],
			});
			return;
		}
		run();
	};

	const unmarkSeasonWatched = (seasonNumber: number) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		unmarkSeason.mutate({
			path: { showId: options.showId },
			query: { mode: "all", seasonNumber },
		});
	};

	const deleteMovieWatchHistoryEntry = (trackedMovieId: string) => {
		if (!isAuthenticated || options.mediaType !== "movie") return;
		deleteMovieEntry.mutate({ path: { trackedMovieId } });
	};

	const deleteEpisodeWatchHistoryEntry = (trackedEpisodeId: string) => {
		if (!isAuthenticated || options.mediaType !== "show") return;
		deleteEpisodeEntry.mutate({ path: { trackedEpisodeId } });
	};

	return {
		updateMovieWatchDate: (id: string, watchedAt: string | null) =>
			updateMovieDate.mutateAsync({
				path: { trackedMovieId: id },
				body: { watchedAt },
			}),
		updateEpisodeWatchDate: (id: string, watchedAt: string | null) =>
			updateEpisodeDate.mutateAsync({
				path: { trackedEpisodeId: id },
				body: { watchedAt },
			}),
		updatingMovieWatchId: updateMovieDate.isPending
			? updateMovieDate.variables?.path.trackedMovieId
			: undefined,
		updatingEpisodeWatchId: updateEpisodeDate.isPending
			? updateEpisodeDate.variables?.path.trackedEpisodeId
			: undefined,
		// Movie
		markMovieWatched,
		unmarkMovieWatched,
		deleteMovieWatchHistoryEntry,
		isMarkMoviePending: markMovie.isPending,
		isUnmarkMoviePending: unmarkMovie.isPending,
		isDeleteMovieEntryPending: deleteMovieEntry.isPending,
		// Show
		markEpisodeWatched,
		unmarkEpisodeWatched,
		markShowWatched,
		unmarkShowWatched,
		markSeasonWatched,
		unmarkSeasonWatched,
		deleteEpisodeWatchHistoryEntry,
		isMarkEpisodePending: markEpisode.isPending,
		isUnmarkEpisodePending: unmarkEpisode.isPending,
		isDeleteEpisodeEntryPending: deleteEpisodeEntry.isPending,
		isMarkShowPending: markShow.isPending,
		isUnmarkShowPending: unmarkShow.isPending,
		isMarkSeasonPending: markSeason.isPending,
		isUnmarkSeasonPending: unmarkSeason.isPending,
	};
}
