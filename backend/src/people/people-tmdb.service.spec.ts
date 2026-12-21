import { afterEach, describe, expect, it, vi } from "vitest";
import { mockEnvironment } from "../../test/env";
import { TmdbNotFoundError, TmdbServiceError } from "../tmdb/tmdb-http";
import { PeopleTmdbService } from "./people-tmdb.service";
import { PeopleController } from "./people.controller";
import { PeopleService } from "./people.service";

function stubTmdb(status: number, body: unknown = {}) {
	const fetchMock = vi.fn(async () => Response.json(body, { status }));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const createService = () =>
	new PeopleService(
		new PeopleTmdbService(mockEnvironment({ TMDB_API_KEY: "test" })),
	);

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([
	["Directing", [1, 2, 1, 3]],
	["Acting", [1, 3, 1, 2]],
] as const)("orders %s credits before pagination", async (department, ids) => {
	const film = { id: 1, title: "Film", release_date: "1999-01-01" };
	const fetchMock = stubTmdb(200, {
		id: 5,
		name: "Person",
		known_for_department: department,
		movie_credits: {
			cast: [film, { id: 3, title: "Documentary", release_date: "2020-01-01" }],
			crew: [
				{ ...film, job: "Director" },
				{ id: 2, title: "Short", job: "Director" },
			],
		},
		tv_credits: {
			cast: [{ id: 1, name: "Interview", first_air_date: "2025-01-01" }],
			crew: [],
		},
	});
	const service = createService();
	await service.getPersonDetails("5");
	const first = await service.getPersonFilmography("5", 1, 2);
	const second = await service.getPersonFilmography("5", 2, 2);
	const items = [...first.items, ...second.items];
	expect(items.map((item) => item.id)).toEqual(ids);
	expect(first.items[0].media_type).toBe(
		department === "Directing" ? "movie" : "tv",
	);
	expect(items.find((item) => item.title === "Film")?.roles).toHaveLength(2);
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe.each(["getPersonDetails", "getPersonFilmography"] as const)(
	"%s when TMDB fails",
	(method) => {
		it("reports a rate limit as an outage, not as a missing person", async () => {
			vi.useFakeTimers();
			stubTmdb(429);
			const failure = new PeopleController(createService())
				[method]("5")
				.catch((error: unknown) => error);
			await vi.runAllTimersAsync();
			expect(await failure).toBeInstanceOf(TmdbServiceError);
		});

		it("reports a missing person", async () => {
			stubTmdb(404);
			await expect(
				new PeopleController(createService())[method]("5"),
			).rejects.toBeInstanceOf(TmdbNotFoundError);
		});
	},
);
