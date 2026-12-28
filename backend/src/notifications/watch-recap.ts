import { isTimeZone } from "../common/time";
import { mediaPath } from "./notification-media-path";
import type {
	NotificationCollectionItemDto,
	WatchRecapDto,
} from "./notifications.dto";

export type Watch = {
	watchedDate: Date | null;
	mediaId: string;
	mediaType: "movie" | "show";
	title: string;
	posterPath: string | null;
	seasonNumber?: number;
	episodeNumber?: number;
};

export function buildWatchRecap(
	watches: Watch[],
	timezone: string,
	titlesPerType = 3,
): {
	recap: WatchRecapDto;
	items: NotificationCollectionItemDto[];
} {
	if (!isTimeZone(timezone)) timezone = "UTC";
	const dated = watches.filter(
		(watch): watch is Watch & { watchedDate: Date } =>
			watch.watchedDate !== null,
	);
	dated.sort(
		(a, b) =>
			a.watchedDate.getTime() - b.watchedDate.getTime() ||
			a.mediaType.localeCompare(b.mediaType) ||
			a.mediaId.localeCompare(b.mediaId) ||
			(a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) ||
			(a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
	);
	const path = (watch: Watch) =>
		mediaPath(
			watch.mediaType === "movie" ? "movies" : "shows",
			watch.mediaId,
			watch.title,
		);
	const highlight = (watch: (typeof dated)[number] | undefined) =>
		watch
			? {
					title:
						watch.mediaType === "show"
							? `${watch.title} · S${watch.seasonNumber} E${watch.episodeNumber}`
							: watch.title,
					path: `${path(watch)}${watch.mediaType === "show" ? `/seasons/${watch.seasonNumber}/episodes/${watch.episodeNumber}` : ""}`,
					watchedAt: watch.watchedDate.toISOString(),
				}
			: null;
	const grouped = new Map<
		string,
		{ watch: Watch; count: number; latest: number }
	>();
	let movieWatches = 0;
	let episodeWatches = 0;
	for (const watch of dated) {
		if (watch.mediaType === "movie") movieWatches++;
		if (watch.mediaType === "show") episodeWatches++;
		const key = `${watch.mediaType}:${watch.mediaId}`;
		const previous = grouped.get(key);
		grouped.set(key, {
			watch,
			count: (previous?.count ?? 0) + 1,
			latest: watch.watchedDate.getTime(),
		});
	}
	const ranked = [...grouped.values()].sort(
		(a, b) =>
			b.count - a.count ||
			b.latest - a.latest ||
			a.watch.mediaId.localeCompare(b.watch.mediaId),
	);
	const items = (["show", "movie"] as const).flatMap((type) =>
		ranked
			.filter(({ watch }) => watch.mediaType === type)
			.slice(0, titlesPerType)
			.map(({ watch, count }) => ({
				mediaId: watch.mediaId,
				mediaType: watch.mediaType,
				title: watch.title,
				posterPath: watch.posterPath,
				overview: "",
				releaseDate: null,
				seasonNumber: null,
				path: path(watch),
				watchCount: count,
			})),
	);
	return {
		recap: {
			movieWatches,
			episodeWatches,
			timezone,
			firstWatch: highlight(dated[0]),
			lastWatch: highlight(dated.at(-1)),
		},
		items,
	};
}
