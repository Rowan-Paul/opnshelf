import { getCheckInSuggestion, type WatchingCheckInDto } from "@opnshelf/api";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";

const startedAt = "2026-12-26T20:00:00.000Z";
const endsAt = "2026-12-26T20:30:00.000Z";
const checkIn = (episode: boolean): WatchingCheckInDto => ({
	rkey: "check-in",
	userDid: "did:plc:test",
	handle: "synthetic.test",
	mediaId: "42",
	title: "Fixture",
	seasonNumber: episode ? 1 : null,
	episodeNumber: episode ? 1 : null,
	startedAt,
	endsAt,
	finishing: false,
});
const watch = (rkey: string, watchedDate: string) => ({
	id: `watch-${rkey}`,
	rkey,
	watchedDate,
	seasonNumber: 1,
	episodeNumber: 1,
});

/** Answers the API requests a suggestion makes, with this Watch history. */
function serve(history: ReturnType<typeof watch>[]) {
	vi.stubGlobal("fetch", async (request: Request) => {
		const path = new URL(request.url).pathname;
		if (path.endsWith("/history")) return Response.json(history);
		if (path.endsWith("/episode/1"))
			return Response.json({
				name: "Episode 1",
				_context: { next: { seasonNumber: 1, episodeNumber: 2 } },
			});
		if (path.endsWith("/episode/2"))
			return Response.json({ name: "Episode 2", air_date: "2020-01-01" });
		if (path === "/shows/tmdb/42") return Response.json({ name: "Fixture" });
		return Response.json({
			suggestion: { kind: "similar", movieId: "43", title: "Next film" },
		});
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
});

it.each([
	["movie", false, "Next film"],
	["episode", true, "Episode 2"],
])("suggests what is next after a %s check-in, dated at its completion", async (_, episode, title) => {
	// Finished early, or at the scheduled end.
	for (const date of ["2026-12-26T20:12:34.567Z", endsAt]) {
		serve([watch("check-in", date)]);
		expect(
			await getCheckInSuggestion(new QueryClient(), checkIn(episode)),
		).toMatchObject({ title });
	}
});

it.each([
	["movie", false],
	["episode", true],
])("suggests nothing when only a separate Watch of the %s exists", async (_, episode) => {
	serve([watch("separate", startedAt), watch("other", endsAt)]);
	expect(
		await getCheckInSuggestion(new QueryClient(), checkIn(episode)),
	).toBeNull();
});
