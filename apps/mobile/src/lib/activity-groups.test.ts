import type { FollowedActivityItemDto } from "@opnshelf/api";
import { describe, expect, it, vi } from "vitest";
import {
	activityDayLabel,
	groupActivities,
	groupActivitiesByDay,
} from "../../../../packages/api/src/activity-groups";

const actor = {
	did: "alex",
	handle: "alex.test",
	followersCount: 0,
	followingCount: 0,
};
function episode(
	id: string,
	activityAt: string,
	extra: Partial<FollowedActivityItemDto> = {},
): FollowedActivityItemDto {
	return {
		id,
		actor,
		type: "episode",
		showId: "1",
		showTitle: "Severance",
		seasonNumber: 1,
		episodeNumber: 1,
		activityAt,
		createdAt: activityAt,
		...extra,
	};
}

describe("daily Activity Feed bundles", () => {
	it("merges pages and rewatches while keeping Users, shows, movies and Reviews separate", () => {
		const older = episode("old", "2026-10-25T09:00:00.000Z");
		const latest = episode("latest", "2026-10-25T10:00:00.000Z");
		const review = episode("review", "2026-10-25T09:30:00.000Z", {
			type: "review",
		});
		const groups = groupActivities(
			[
				older,
				review,
				latest,
				older,
				episode("other-show", older.activityAt, { showId: "2" }),
				episode("other-user", older.activityAt, {
					actor: { ...actor, did: "sam" },
				}),
				episode("movie", older.activityAt, { type: "movie", movieId: "1" }),
			],
			"Europe/Amsterdam",
			Date.parse(latest.activityAt),
		);
		expect(groups).toHaveLength(5);
		expect(groups[0].items.map((item) => item.id)).toEqual(["latest", "old"]);
		expect(groups[0].label).toBe("Today");
		expect(groups[1].items).toEqual([review]);
		expect(groupActivities([older], "UTC")[0].id).toBe(
			groupActivities([older, latest], "UTC")[0].id,
		);
	});

	it("merges a Review into the Watch of the same movie or episode that day", () => {
		const at = (time: string) => `2026-12-27T${time}:00.000Z`;
		const movie = { type: "movie", movieId: "9", showId: undefined } as const;
		const review = { type: "review" } as const;
		const shape = (...activities: FollowedActivityItemDto[]) =>
			groupActivities(activities, "UTC").map((group) => [
				group.items.map((item) => item.id).join("+"),
				group.review?.id,
			]);
		const watch = episode("watch", at("04:57"), movie);
		const written = (id: string, time: string, extra = {}) =>
			episode(id, at(time), { ...movie, ...review, ...extra });

		expect(shape(written("after", "05:03"), watch)).toEqual([
			["watch", "after"],
		]);
		expect(shape(watch, written("before", "04:00"))).toEqual([
			["watch", "before"],
		]);
		// The pair takes the place of its newest Activity.
		expect(
			shape(
				written("after", "05:03"),
				episode("between", at("05:00"), { movieId: "10", type: "movie" }),
				watch,
			),
		).toEqual([
			["watch", "after"],
			["between", undefined],
		]);
		// Each Review joins at most one Watch, the nearest unpaired one.
		expect(
			shape(
				written("second", "06:00"),
				written("first", "05:03"),
				watch,
				episode("rewatch", at("03:00"), movie),
			),
		).toEqual([
			["second", undefined],
			["watch", "first"],
			["rewatch", undefined],
		]);

		const other = { actor: { ...actor, did: "sam" } };
		expect(shape(written("sam", "05:03", other), watch)).toHaveLength(2);
		expect(
			shape(written("film", "05:03", { movieId: "8" }), watch),
		).toHaveLength(2);
		expect(
			groupActivities(
				[
					episode("next-day", "2026-12-28T00:10:00.000Z", {
						...movie,
						...review,
					}),
					watch,
				],
				"UTC",
			),
		).toHaveLength(2);
	});

	it("merges an episode Review only when that episode is the day's whole bundle", () => {
		const at = "2026-12-27T10:00:00.000Z";
		const watch = episode("watch", at);
		const review = (extra: Partial<FollowedActivityItemDto> = {}) =>
			episode("review", "2026-12-27T11:00:00.000Z", {
				type: "review",
				...extra,
			});
		const counts = (...activities: FollowedActivityItemDto[]) =>
			groupActivities(activities, "UTC").length;
		expect(counts(review(), watch)).toBe(1);
		expect(counts(review({ episodeNumber: 2 }), watch)).toBe(2);
		expect(counts(review({ episodeNumber: undefined }), watch)).toBe(2);
		expect(
			counts(review(), watch, episode("next", at, { episodeNumber: 2 })),
		).toBe(2);
	});

	it("uses viewer calendar days across midnight and DST, including Yesterday", () => {
		const now = Date.parse("2026-03-09T05:00:00.000Z");
		const groups = groupActivities(
			[
				episode("today", new Date(now).toISOString()),
				episode("yesterday", "2026-03-08T05:30:00.000Z"),
				episode("earlier", "2026-03-08T04:30:00.000Z"),
			],
			"America/New_York",
			now,
		);
		expect(groups.map((g) => g.label)).toEqual([
			"Today",
			"Yesterday",
			"Saturday, March 7",
		]);
	});

	it("formats older groups without a locale lookup per item", () => {
		const lookup = vi.spyOn(Date.prototype, "toLocaleDateString");
		try {
			const groups = groupActivities(
				["a", "b"].map((id) =>
					episode(id, "2026-01-01T23:30:00Z", { showId: id }),
				),
				"Europe/Amsterdam",
				Date.parse("2026-01-10T12:00:00Z"),
			);
			expect(groups.map((group) => group.label)).toEqual([
				"Friday, January 2",
				"Friday, January 2",
			]);
			expect(lookup).not.toHaveBeenCalled();
		} finally {
			lookup.mockRestore();
		}
	});

	it("expands complete server bundles and keeps a bundle's newest Watch first", () => {
		const first = episode("a", "2026-10-25T10:00:00.000Z");
		const second = episode("b", "2026-10-25T11:00:00.000Z");
		const groups = groupActivities(
			[{ ...second, id: "bundle", episodeWatches: [first, second] }],
			"UTC",
		);
		expect(groups[0].items.map((item) => item.id)).toEqual(["b", "a"]);
	});

	it("splits the feed into days with their bundles, newest day first", () => {
		const days = groupActivitiesByDay(
			[
				episode("b", "2026-12-21T09:00:00.000Z"),
				episode("a", "2026-12-22T04:05:00.000Z"),
				episode("c", "2026-12-21T08:00:00.000Z", { showId: "2" }),
			],
			"UTC",
			Date.parse("2026-12-22T12:00:00.000Z"),
		);
		expect(
			days.map((day) => [day.label, day.groups.map((g) => g.items[0].id)]),
		).toEqual([
			["Today", ["a"]],
			["Yesterday", ["b", "c"]],
		]);
	});

	it("names days in the viewer's timezone and adds the year only when it differs", () => {
		const label = activityDayLabel(
			"Europe/Amsterdam",
			Date.parse("2027-01-02T12:00:00.000Z"),
			"short",
		);
		// 23:30 UTC is already the next day in Amsterdam.
		expect(label("2027-01-01T23:30:00.000Z").label).toBe("Today");
		expect(label("2026-12-31T23:30:00.000Z").label).toBe("Yesterday");
		expect(label("2026-12-20T12:00:00.000Z").label).toBe("Sun, Dec 20, 2026");
	});
});
