import { knownForTitles } from "@opnshelf/api";
import { expect, it } from "vitest";

it("highlights directed films without changing the full filmography", () => {
	const appearance = {
		id: 1,
		title: "Interview",
		media_type: "movie",
		vote_average: 10,
	};
	const film = {
		id: 2,
		title: "Film",
		media_type: "movie",
		vote_average: 8,
		roles: [{ type: "cast" }, { type: "crew", job: "Director" }],
	};
	const items = [film, appearance];
	expect(knownForTitles(items, "Directing")).toEqual([film]);
	expect(knownForTitles(items, "Acting")).toEqual([appearance, film]);
	expect(knownForTitles([appearance], "Directing")).toEqual([appearance]);
	expect(items).toEqual([film, appearance]);
});
