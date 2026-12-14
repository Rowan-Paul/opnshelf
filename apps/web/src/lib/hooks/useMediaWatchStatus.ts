import {
	moviesControllerGetMovieWatchHistoryOptions,
	moviesControllerGetUserMovieWatchCountsOptions,
	movieWatchCount,
	showsControllerGetShowWatchHistoryOptions,
} from "@opnshelf/api";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "#/lib/auth-context";
import { seasonWatchCounts } from "#/lib/season-watch-counts";

interface UseMediaWatchStatusShowOptions {
	mediaType: "show";
	showId: string;
	/** Show poster grids use the batched progress endpoint instead. */
	skipHistory?: boolean;
}

interface UseMediaWatchStatusMovieOptions {
	mediaType: "movie";
	movieId: string;
	/**
	 * Poster cards only need the count, which the shared user-movies list
	 * carries; fetching each card's full history was one request per poster.
	 */
	skipHistory?: boolean;
}

type UseMediaWatchStatusOptions =
	| UseMediaWatchStatusShowOptions
	| UseMediaWatchStatusMovieOptions;

export function useMediaWatchStatus(options: UseMediaWatchStatusOptions) {
	const { user, isAuthenticated } = useAuth();
	const userDid = user?.did || "";

	// Movie queries
	// Counts only: one small shared answer for every card on the page, not the
	// user's full movie list with every movie's details.
	const { data: userMovies } = useQuery({
		...moviesControllerGetUserMovieWatchCountsOptions({
			path: { userDid },
		}),
		enabled: isAuthenticated && options.mediaType === "movie",
	});

	const { data: movieWatchHistory } = useQuery({
		...moviesControllerGetMovieWatchHistoryOptions({
			path: {
				userDid,
				movieId: options.mediaType === "movie" ? options.movieId : "",
			},
		}),
		enabled:
			isAuthenticated && options.mediaType === "movie" && !options.skipHistory,
	});

	// Show queries
	const { data: showWatchHistory } = useQuery({
		...showsControllerGetShowWatchHistoryOptions({
			path: {
				userDid,
				showId: options.mediaType === "show" ? options.showId : "",
			},
		}),
		enabled:
			isAuthenticated && options.mediaType === "show" && !options.skipHistory,
	});

	const totalMovieWatches =
		options.mediaType === "movie" && Array.isArray(userMovies)
			? movieWatchCount(userMovies, options.movieId)
			: 0;

	const episodeWatchCount = (season: number, episode: number) =>
		options.mediaType === "show"
			? (seasonWatchCounts(showWatchHistory, season).byEpisode.get(episode) ??
				0)
			: 0;

	return {
		// Common
		isAuthenticated,
		// Movie
		isWatched:
			options.mediaType === "movie" ? totalMovieWatches > 0 : undefined,
		movieWatchHistory,
		movieWatchCount:
			options.mediaType === "movie" ? totalMovieWatches : undefined,
		episodeWatchCount,
	};
}
