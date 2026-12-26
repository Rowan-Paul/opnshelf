/**
 * The database stores 0 for "no season or episode", but season 0 also holds a
 * show's specials. Only the media type tells them apart, and a client that gets
 * no season back acts on another title: the whole show.
 */
export function mediaCoordinates(item: {
	mediaType: string;
	seasonNumber: number;
	episodeNumber: number;
}) {
	const isEpisode = item.mediaType === "episode";
	return {
		seasonNumber:
			isEpisode || item.mediaType === "season" ? item.seasonNumber : undefined,
		episodeNumber: isEpisode ? item.episodeNumber : undefined,
	};
}
