import type { QueryClient } from "@tanstack/react-query";
import {
	moviesControllerGetMovieWatchHistoryOptions,
	moviesControllerGetWatchSuggestionOptions,
	showsControllerGetEpisodeDetailsOptions,
	showsControllerGetShowDetailsOptions,
	showsControllerGetShowWatchHistoryOptions,
} from "./generated/@tanstack/react-query.gen";
import type { WatchingCheckInDto } from "./generated/types.gen";
import { epochMs, nowMs } from "./time";

export async function getCheckInSuggestion(
	client: QueryClient,
	completed: WatchingCheckInDto,
) {
	const {
		userDid,
		mediaId: showId,
		startedAt,
		seasonNumber,
		episodeNumber,
	} = completed;
	if (seasonNumber == null || episodeNumber == null) {
		const movieHistory = moviesControllerGetMovieWatchHistoryOptions({
			path: { userDid, movieId: completed.mediaId },
		});
		await client.cancelQueries({
			queryKey: movieHistory.queryKey,
			exact: true,
		});
		const history = await client.fetchQuery({ ...movieHistory, staleTime: 0 });
		if (!history.some((entry) => entry.watchedDate === startedAt)) return null;
		const { suggestion } = await client.fetchQuery(
			moviesControllerGetWatchSuggestionOptions({
				path: { movieId: completed.mediaId },
			}),
		);
		return suggestion
			? { ...suggestion, artworkPath: suggestion.posterPath }
			: null;
	}

	const showHistory = showsControllerGetShowWatchHistoryOptions({
		path: { userDid, showId },
	});
	await client.cancelQueries({ queryKey: showHistory.queryKey, exact: true });
	const history = await client.fetchQuery({ ...showHistory, staleTime: 0 });
	if (
		!history.some(
			(entry) =>
				entry.seasonNumber === seasonNumber &&
				entry.episodeNumber === episodeNumber &&
				entry.watchedDate === startedAt,
		)
	)
		return null;

	const current = await client.fetchQuery(
		showsControllerGetEpisodeDetailsOptions({
			path: {
				showId,
				seasonNumber: String(seasonNumber),
				episodeNumber: String(episodeNumber),
			},
		}),
	);
	const next = current._context?.next;
	if (!next) return null;

	const episode = await client.fetchQuery(
		showsControllerGetEpisodeDetailsOptions({
			path: {
				showId,
				seasonNumber: String(next.seasonNumber),
				episodeNumber: String(next.episodeNumber),
			},
		}),
	);
	const airDate = epochMs(episode.air_date ?? "");
	if (!Number.isFinite(airDate) || airDate > nowMs()) return null;

	const show = await client
		.fetchQuery(showsControllerGetShowDetailsOptions({ path: { showId } }))
		.catch(() => undefined);
	return {
		kind: "episode" as const,
		target: { mediaId: showId, ...next },
		title: episode.name,
		showName: show?.name,
		artworkPath: episode.still_path,
		runtime: episode.runtime,
	};
}
