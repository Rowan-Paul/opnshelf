import { parseScopedShowMediaId } from "./activity-feed.mapping";

describe("parseScopedShowMediaId", () => {
	it("parses bare show, season and episode scopes", () => {
		expect(parseScopedShowMediaId("show-1")).toEqual({ showId: "show-1" });
		expect(parseScopedShowMediaId("show-1:season:2")).toEqual({
			showId: "show-1",
			seasonNumber: 2,
		});
		expect(parseScopedShowMediaId("show-1:season:2:episode:4")).toEqual({
			showId: "show-1",
			seasonNumber: 2,
			episodeNumber: 4,
		});
	});

	it("treats malformed scopes as a bare show id", () => {
		expect(parseScopedShowMediaId("show-1:season:x")).toEqual({
			showId: "show-1:season:x",
		});
	});
});
