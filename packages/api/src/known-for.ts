import type { PersonFilmographyItemDto } from "./generated/types.gen";

export function knownForTitles(
	items: PersonFilmographyItemDto[],
	department?: string,
) {
	const rated = items.filter(item => (item.vote_average ?? 0) > 0);
	const directed =
		department === "Directing"
			? rated.filter(
					item =>
						item.media_type === "movie" &&
						item.roles?.some(role => role.job === "Director"),
				)
			: [];
	return (directed.length ? directed : rated)
		.sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0))
		.slice(0, 6);
}
