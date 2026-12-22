import { useInfiniteQuery } from "@tanstack/react-query";
import { shelfControllerGetUserShelfInfiniteOptions } from "./generated/@tanstack/react-query.gen";
import type { ShelfResponseDto } from "./generated/types.gen";
import type { EpisodeGrouping } from "./shelf-grouping";
import { formatInstant } from "./time";

export type ShelfEpisode = Extract<ShelfResponseDto["items"][number], { type: "episode" }>;

export function useShelfEpisodes(userDid: string, id: string, grouping: EpisodeGrouping) {
	const query = useInfiniteQuery({
		...shelfControllerGetUserShelfInfiniteOptions({
			path: { userDid },
			query: {
				type: "episode",
				groupEpisodes: grouping === "day" ? "day" : "show",
				episodeGroupId: id,
				pageSize: 50,
				sortOrder: "desc",
			},
		}),
		initialPageParam: 1,
		getNextPageParam: page => page.hasNextPage ? page.page + 1 : undefined,
	});
	const episodes = query.data?.pages.flatMap(page => page.items.filter(item => item.type === "episode")) ?? [];
	return {
		episodes,
		loading: query.isLoading,
		error: query.isError,
		busy: query.isFetching,
		more: query.hasNextPage ? "Load more" : undefined,
		load: () => {
			if (query.isError && !query.isFetchNextPageError) void query.refetch();
			else void query.fetchNextPage();
		},
	};
}

export function shelfEpisodeTitle(item: ShelfEpisode) {
	return `S${item.seasonNumber}E${item.episodeNumber}${item.episodeTitle ? ` · ${item.episodeTitle}` : ""}`;
}

const deviceDateTime = (date: string) => formatInstant(date, undefined, { dateStyle: "medium", timeStyle: "short" });

export function shelfEpisodeTime(item: ShelfEpisode, format = deviceDateTime) {
	return item.watchedDate ? format(item.watchedDate) : "No date";
}
