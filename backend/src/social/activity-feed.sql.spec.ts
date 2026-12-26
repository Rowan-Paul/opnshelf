import {
	followedActivityFeedQuery,
	followedActivityGroupsQuery,
	followedActivityWindowQuery,
	movieWatchersQuery,
	showWatchersQuery,
} from "./activity-feed.sql";

/** Titles, artwork and Ratings may only be joined once the page is chosen. */
function expectDetailsAfterPaging(sql: string) {
	const paged = sql.indexOf("OFFSET");
	expect(paged).toBeGreaterThan(-1);
	for (const table of ["Movie", "Show", "Episode", "Rating"])
		expect(sql.indexOf(`"${table}"`)).toBeGreaterThan(paged);
}

describe("activity feed SQL", () => {
	it("binds every followed did, the offset and the limit as parameters", () => {
		const query = followedActivityFeedQuery(["did:plc:a", "did:plc:b"], 20, 10);

		// The DID list appears in all three UNION branches, then OFFSET/LIMIT.
		expect(query.values).toEqual([
			"did:plc:a",
			"did:plc:b",
			"did:plc:a",
			"did:plc:b",
			"did:plc:a",
			"did:plc:b",
			20,
			10,
		]);
		const text = query.strings.join(" ");
		expect(text).not.toContain("did:plc:a");
		expect(text).toContain('tm."watchedDate" IS NOT NULL');
		expect(text).toContain('te."watchedDate" IS NOT NULL');
		expect(text).toContain('r.markdown AS "reviewContent"');
		expect(text).toContain("UNION ALL");
		expectDetailsAfterPaging(text);
	});

	it("counts and places grouped Activities without reading any details", () => {
		const query = followedActivityWindowQuery(
			["did:plc:a"],
			20,
			10,
			"America/New_York",
		);
		const sql = query.strings.join(" ");
		expect(query.values).toContain("America/New_York");
		expect(sql).toContain(`AT TIME ZONE 'UTC' AT TIME ZONE`);
		for (const table of ["Movie", "Show", "Episode", "Rating"])
			expect(sql).not.toContain(`"${table}"`);
	});

	it("paginates whole daily bundles inside the page's time range", () => {
		const newest = new Date("2026-03-09T03:50:00Z");
		const oldest = new Date("2026-03-08T03:50:00Z");
		const query = followedActivityGroupsQuery(
			["did:plc:a"],
			{ newest, oldest },
			1,
			1,
			"America/New_York",
		);
		const sql = query.strings.join(" ");
		expect(query.values).toEqual(
			expect.arrayContaining(["America/New_York", newest, oldest]),
		);
		expect(sql).toContain('INNER JOIN groups USING ("groupId")');
		expectDetailsAfterPaging(sql);
	});

	it("binds the movie id for movie watchers", () => {
		const query = movieWatchersQuery(["did:plc:a"], "movie-1");

		expect(query.values).toEqual(["did:plc:a", "movie-1"]);
		expect(query.strings.join(" ")).toContain('tm."movieId" = ');
	});

	it("adds season and episode conditions only when scoped", () => {
		const show = showWatchersQuery(["did:plc:a"], { showId: "show-1" });
		expect(show.values).toEqual(["did:plc:a", "show-1"]);
		expect(show.strings.join(" ")).not.toContain('te."seasonNumber" = ');

		const season = showWatchersQuery(["did:plc:a"], {
			showId: "show-1",
			seasonNumber: 2,
		});
		expect(season.values).toEqual(["did:plc:a", "show-1", 2]);
		const seasonText = season.strings.join(" ");
		expect(seasonText).toContain('te."seasonNumber" = ');
		expect(seasonText).not.toContain('te."episodeNumber" = ');

		const episode = showWatchersQuery(["did:plc:a"], {
			showId: "show-1",
			seasonNumber: 2,
			episodeNumber: 4,
		});
		expect(episode.values).toEqual(["did:plc:a", "show-1", 2, 4]);
		expect(episode.strings.join(" ")).toContain('te."episodeNumber" = ');
	});
});
