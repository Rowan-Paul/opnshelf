import { mockEnvironment } from "../../test/env";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import { PeopleTmdbService } from "./people-tmdb.service";
import { PeopleService } from "./people.service";

it.each([
	["Directing", [1, 2, 1, 3]],
	["Acting", [1, 3, 1, 2]],
] as const)("orders %s credits before pagination", async (department, ids) => {
	const tmdb = new PeopleTmdbService(mockEnvironment());
	vi.spyOn(tmdb, "getPersonDetails").mockResolvedValue({
		id: 5,
		name: "Person",
		known_for_department: department,
	});
	const film = { id: 1, title: "Film", release_date: "1999-01-01" };
	vi.spyOn(tmdb, "getPersonMovieCredits").mockResolvedValue({
		cast: [film, { id: 3, title: "Documentary", release_date: "2020-01-01" }],
		crew: [
			{ ...film, job: "Director" },
			{ id: 2, title: "Short", job: "Director" },
		],
	});
	vi.spyOn(tmdb, "getPersonTvCredits").mockResolvedValue({
		cast: [{ id: 1, name: "Interview", first_air_date: "2025-01-01" }],
		crew: [],
	});
	const service = new PeopleService(tmdb);
	const first = await service.getPersonFilmography("5", 1, 2);
	const second = await service.getPersonFilmography("5", 2, 2);
	const items = [...first.items, ...second.items];
	expect(items.map((item) => item.id)).toEqual(ids);
	expect(first.items[0].media_type).toBe(
		department === "Directing" ? "movie" : "tv",
	);
	expect(items.find((item) => item.title === "Film")?.roles).toHaveLength(2);
});

describe("when person details fail", () => {
	function filmographyWith(error: Error) {
		const tmdb = new PeopleTmdbService(mockEnvironment());
		vi.spyOn(tmdb, "getPersonDetails").mockRejectedValue(error);
		vi.spyOn(tmdb, "getPersonMovieCredits").mockResolvedValue({
			cast: [{ id: 3, title: "Documentary", release_date: "2020-01-01" }],
			crew: [
				{ id: 1, title: "Film", release_date: "1999-01-01", job: "Director" },
			],
		});
		vi.spyOn(tmdb, "getPersonTvCredits").mockResolvedValue({
			cast: [],
			crew: [],
		});
		return tmdb.getCombinedFilmography("5");
	}

	it("keeps date order during a TMDB outage", async () => {
		const items = await filmographyWith(
			new TmdbServiceError("Person not found", 503),
		);
		expect(items.map((item) => item.id)).toEqual([3, 1]);
	});

	it("still reports a missing person", async () => {
		await expect(
			filmographyWith(new TmdbNotFoundError("Person not found", 404)),
		).rejects.toBeInstanceOf(TmdbNotFoundError);
	});
});
