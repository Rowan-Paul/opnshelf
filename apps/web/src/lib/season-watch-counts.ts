type History = readonly { seasonNumber: number; episodeNumber: number }[];
type Counts = { total: number; byEpisode: Map<number, number> };

// Cards and the Season page observe the same immutable query result.
const indexes = new WeakMap<History, Map<number, Counts>>();
const empty: Counts = { total: 0, byEpisode: new Map() };

export function seasonWatchCounts(
	history: History | undefined,
	seasonNumber: number,
): { total: number; byEpisode: ReadonlyMap<number, number> } {
	if (!history?.length) return empty;
	let seasons = indexes.get(history);
	if (!seasons) {
		seasons = new Map<number, Counts>();
		for (const { seasonNumber, episodeNumber } of history) {
			let counts = seasons.get(seasonNumber);
			if (!counts) {
				counts = { total: 0, byEpisode: new Map() };
				seasons.set(seasonNumber, counts);
			}
			counts.total++;
			const episodes = counts.byEpisode;
			episodes.set(episodeNumber, (episodes.get(episodeNumber) ?? 0) + 1);
		}
		indexes.set(history, seasons);
	}
	return seasons.get(seasonNumber) ?? empty;
}
