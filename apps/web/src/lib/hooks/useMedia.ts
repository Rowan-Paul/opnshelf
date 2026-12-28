import {
	invalidateWatchActivityQueries,
	type MoviesControllerGetMovieDetailsResponse,
	type MoviesControllerGetUserMoviesResponse,
	moviesControllerGetUserMoviesOptions,
	moviesControllerGetWatchProvidersOptions,
	moviesControllerMarkWatched,
	moviesControllerUnmarkWatched,
	type ShowsControllerGetShowDetailsResponse,
	type ShowsControllerGetUserShowsResponse,
	showsControllerGetEpisodeDetailsOptions,
	showsControllerGetSeasonDetailsOptions,
	showsControllerGetShowDetailsOptions,
	showsControllerGetShowWatchHistoryOptions,
	showsControllerGetUserShowsOptions,
	showsControllerGetUserUpNextOptions,
	showsControllerGetWatchProvidersOptions,
	showsControllerMarkWatched,
	showsControllerUnmarkWatched,
} from "@opnshelf/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "#/lib/auth-context";
import { movieDetailsQueryOptions } from "#/lib/movie-loader-diagnostics";
import { captureWatchLogged } from "#/lib/product-events";
import {
	cachedCompletionProgress,
	celebrateWatchCompletion,
} from "#/lib/watch-completion";

// Movie detail hook
export function useMovieDetails(movieId: string) {
	return useQuery({
		...movieDetailsQueryOptions(movieId),
		enabled: !!movieId,
	});
}

// Movie watch providers
export function useMovieWatchProviders(movieId: string, country = "US") {
	return useQuery({
		...moviesControllerGetWatchProvidersOptions({
			path: { movieId },
			query: { country },
		}),
		enabled: !!movieId,
	});
}

// User's tracked movies
export function useUserMovies(userDid: string) {
	return useQuery({
		...moviesControllerGetUserMoviesOptions({
			path: { userDid },
		}),
		enabled: !!userDid,
	});
}

// Mark movie as watched mutation
export function useMarkMovieWatched() {
	const queryClient = useQueryClient();

	return useMutation({
		mutationKey: ["movies", "markWatched"],
		mutationFn: async (variables: { body: { movieId: string } }) => {
			const result = await moviesControllerMarkWatched(variables);
			return result.data;
		},
		onSuccess: () => {
			toast.success("Added to shelf");
			invalidateWatchActivityQueries(queryClient);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to add to shelf",
			);
		},
	});
}

// Unmark movie as watched mutation
export function useUnmarkMovieWatched() {
	const queryClient = useQueryClient();

	return useMutation({
		mutationKey: ["movies", "unmarkWatched"],
		mutationFn: async (variables: { path: { movieId: string } }) => {
			const result = await moviesControllerUnmarkWatched(variables);
			return result.data;
		},
		onSuccess: () => {
			toast.success("Removed from shelf");
			invalidateWatchActivityQueries(queryClient);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error ? error.message : "Failed to remove from shelf",
			);
		},
	});
}

// Show detail hook
export function useShowDetails(showId: string) {
	return useQuery({
		...showsControllerGetShowDetailsOptions({
			path: { showId },
		}),
		enabled: !!showId,
	});
}

// Show watch providers
export function useShowWatchProviders(showId: string, country = "US") {
	return useQuery({
		...showsControllerGetWatchProvidersOptions({
			path: { showId },
			query: { country },
		}),
		enabled: !!showId,
	});
}

// Episode detail hook
export function useEpisodeDetails(
	showId: string,
	seasonNumber: string,
	episodeNumber: string,
) {
	return useQuery({
		...showsControllerGetEpisodeDetailsOptions({
			path: { showId, seasonNumber, episodeNumber },
		}),
		enabled: !!showId && !!seasonNumber && !!episodeNumber,
	});
}

// User's tracked shows with pagination
export function useUserShows(userDid: string, _pageSize = 20) {
	return useQuery({
		...showsControllerGetUserShowsOptions({
			path: { userDid },
		}),
		enabled: !!userDid,
	});
}

// Get "Up Next" episodes for user, optionally for a single show
export function useUserUpNext(userDid: string, showId?: string) {
	return useQuery({
		...showsControllerGetUserUpNextOptions({
			path: { userDid },
			query: showId ? { showId } : undefined,
		}),
		enabled: !!userDid,
	});
}

// Mark episode as watched mutation
export function useMarkEpisodeWatched() {
	const { user } = useAuth();
	const queryClient = useQueryClient();

	return useMutation({
		onMutate: (variables) => ({
			completionBefore: cachedCompletionProgress(
				queryClient,
				variables.body.showId,
				user?.did,
			),
		}),
		mutationKey: ["shows", "markEpisodeWatched"],
		mutationFn: async (variables: {
			body: { showId: string; seasonNumber: number; episodeNumber: number };
		}) => {
			const result = await showsControllerMarkWatched({
				...variables,
				throwOnError: true,
			});
			return result.data;
		},
		onSuccess: (_data, variables, context) => {
			void celebrateWatchCompletion(
				context?.completionBefore,
				variables.body.seasonNumber,
			);
			captureWatchLogged("show", "episode");
			toast.success("Episode added to shelf");
			invalidateWatchActivityQueries(queryClient);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to add episode to shelf",
			);
		},
	});
}

// Unmark episode as watched mutation
export function useUnmarkEpisodeWatched() {
	const queryClient = useQueryClient();

	return useMutation({
		mutationKey: ["shows", "unmarkEpisodeWatched"],
		mutationFn: async (variables: {
			path: { showId: string };
			query?: {
				mode?: "latest" | "all";
				seasonNumber?: number;
				episodeNumber?: number;
			};
		}) => {
			const result = await showsControllerUnmarkWatched({
				...variables,
				throwOnError: true,
			});
			return result.data;
		},
		onSuccess: () => {
			toast.success("Episode removed from shelf");
			invalidateWatchActivityQueries(queryClient);
		},
		onError: (error) => {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to remove episode from shelf",
			);
		},
	});
}

// Show watch history hook
export function useShowWatchHistory(showId: string) {
	const { user } = useAuth();
	const userDid = user?.did || "";

	return useQuery({
		...showsControllerGetShowWatchHistoryOptions({
			path: { userDid: userDid || "", showId },
		}),
		enabled: !!userDid && !!showId,
	});
}

// Season detail hook
export function useSeasonDetails(showId: string, seasonNumber: string) {
	return useQuery({
		...showsControllerGetSeasonDetailsOptions({
			path: { showId, seasonNumber },
		}),
		enabled: !!showId && !!seasonNumber,
	});
}

// Episode watch actions with loading-state tracking
export function useEpisodeWatchActions(showId: string) {
	const { isAuthenticated } = useAuth();
	const [processingEpisode, setProcessingEpisode] = useState<{
		seasonNumber: number;
		episodeNumber: number;
	} | null>(null);
	const [unmarkingEpisode, setUnmarkingEpisode] = useState<{
		seasonNumber: number;
		episodeNumber: number;
	} | null>(null);

	const markEpisodeMutation = useMarkEpisodeWatched();
	const unmarkEpisodeMutation = useUnmarkEpisodeWatched();

	const handleMarkEpisode = (seasonNumber: number, episodeNumber: number) => {
		if (!isAuthenticated) return;
		setProcessingEpisode({ seasonNumber, episodeNumber });
		markEpisodeMutation.mutate(
			{ body: { showId, seasonNumber, episodeNumber } },
			{ onSettled: () => setProcessingEpisode(null) },
		);
	};

	const handleUnmarkEpisode = (
		seasonNumber: number,
		episodeNumber: number,
		mode: "latest" | "all" = "latest",
	) => {
		if (!isAuthenticated) return;
		setUnmarkingEpisode({ seasonNumber, episodeNumber });
		unmarkEpisodeMutation.mutate(
			{
				path: { showId },
				query: { seasonNumber, episodeNumber, mode },
			},
			{ onSettled: () => setUnmarkingEpisode(null) },
		);
	};

	return {
		processingEpisode,
		unmarkingEpisode,
		handleMarkEpisode,
		handleUnmarkEpisode,
	};
}

// Type exports
export type {
	MoviesControllerGetMovieDetailsResponse,
	MoviesControllerGetUserMoviesResponse,
	ShowsControllerGetShowDetailsResponse,
	ShowsControllerGetUserShowsResponse,
};
