import { showWatchersQuery } from "./activity-feed.sql";

describe("activity feed SQL", () => {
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
