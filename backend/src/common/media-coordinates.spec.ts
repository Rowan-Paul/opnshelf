import { mapLibraryItemToDto } from "../library/library-mappers";
import { mapItemToDto } from "../lists/list-mappers";

const show = {
	showId: "7",
	title: "Severance",
	posterPath: null,
	backdropPath: null,
	firstAirYear: null,
	firstAirDate: null,
	overview: null,
	colors: null,
};
const row = {
	id: "i",
	rkey: "r",
	uri: "u",
	mediaId: "7",
	format: "dvd",
	boxSet: null,
	notes: null,
	position: 0,
	createdAt: new Date(0),
	movie: null,
	show,
};

describe("season 0 in responses", () => {
	it.each([
		["episode", 0, 5, 0, 5],
		["season", 0, 0, 0, undefined],
		["season", 2, 0, 2, undefined],
		["show", 0, 0, undefined, undefined],
	] as const)(
		"sends a stored %s %i/%i as %s/%s",
		(mediaType, seasonNumber, episodeNumber, season, episode) => {
			const item = { ...row, mediaType, seasonNumber, episodeNumber };
			for (const dto of [
				mapItemToDto(item),
				mapLibraryItemToDto(item as Parameters<typeof mapLibraryItemToDto>[0]),
			])
				for (const target of [dto, dto.media]) {
					expect(target.seasonNumber).toBe(season);
					expect(target.episodeNumber).toBe(episode);
				}
		},
	);
});
