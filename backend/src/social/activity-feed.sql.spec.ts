import {
	followedActivityFeedQuery,
	followedActivityGroupsQuery,
	followedActivityWindowQuery,
	showWatchersQuery,
} from "./activity-feed.sql";

describe("activity feed SQL", () => {
	// Joining these onto every followed Watch returns the same feed, only
	// seconds later, so no other test would notice.
	it("joins details only once the page is chosen", () => {
		const details = /"(Movie|Show|Episode|Rating)"/;
		const dids = ["did:plc:a"];
		const at = new Date("2026-03-09T03:50:00Z");
		const range = { newest: at, oldest: at };
		for (const query of [
			followedActivityFeedQuery(dids, 20, 10),
			followedActivityGroupsQuery(dids, range, 0, 10, "UTC"),
		]) {
			const [choosePage, readPage] = query.sql.split("OFFSET");
			expect(choosePage).not.toMatch(details);
			expect(readPage).toMatch(details);
		}
		expect(followedActivityWindowQuery(dids, 20, 10, "UTC").sql).not.toMatch(
			details,
		);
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
