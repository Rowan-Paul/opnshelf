import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { ActivityFeedService } from "./activity-feed.service";
import { CirclesService } from "./circles.service";
import { BlueskyFollowsService } from "./bluesky-follows.service";
import { SocialUsersService } from "./social-users.service";

// Opt-in against a disposable local database; never use backend/.env.
const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Social integration tests require a local database");

describe.skipIf(!url)("daily Activity Feed bundles on PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const prisma = db as unknown as PrismaService;
	const users = new SocialUsersService(prisma, new BlueskyFollowsService());
	const circles = new CirclesService(prisma, users);
	const service = new ActivityFeedService(prisma, users, circles);
	const prefix = `activity-test-${randomUUID()}`;
	const viewer = `${prefix}-viewer`,
		alex = `${prefix}-alex`,
		sam = `${prefix}-sam`,
		hidden = `${prefix}-private`;
	const show = `${prefix}-show`,
		otherShow = `${prefix}-other`;
	const record = (rkey: string) => ({
		rkey,
		uri: `at://fixture/${rkey}`,
		cid: "fixture",
	});
	let circleId: string;

	beforeAll(async () => {
		await db.user.createMany({
			data: [viewer, alex, sam, hidden].map((did) => ({
				did,
				handle: `${did}.test`,
				timezone: "America/New_York",
				watchVisibility: did === hidden ? "private" : "public",
			})),
		});
		await db.show.createMany({
			data: [show, otherShow].map((showId) => ({ showId, title: showId })),
		});
		await db.follow.createMany({
			data: [alex, sam, hidden].map((followingDid) => ({
				followerDid: viewer,
				followingDid,
				...record(followingDid),
			})),
		});
		const circle = await db.circle.create({
			data: {
				ownerDid: viewer,
				name: "Alex",
				members: { create: { followerDid: viewer, followingDid: alex } },
			},
		});
		circleId = circle.id;
		await db.trackedEpisode.createMany({
			data: [
				// All eight Watches belong to March 8 in New York, even after UTC midnight.
				...Array.from({ length: 8 }, (_, i) => ({
					userDid: alex,
					showId: show,
					seasonNumber: 1,
					episodeNumber: (i % 4) + 1,
					...record(`watch-${i}`),
					watchedDate: new Date(Date.UTC(2026, 2, 9, 3, 50 - i)),
				})),
				{
					userDid: alex,
					showId: show,
					seasonNumber: 1,
					episodeNumber: 9,
					...record("next-day"),
					watchedDate: new Date("2026-03-09T04:01:00Z"),
				},
				{
					userDid: sam,
					showId: show,
					seasonNumber: 1,
					episodeNumber: 1,
					...record("sam"),
					watchedDate: new Date("2026-03-09T03:30:00Z"),
				},
				{
					userDid: alex,
					showId: otherShow,
					seasonNumber: 1,
					episodeNumber: 1,
					...record("other-show"),
					watchedDate: new Date("2026-03-09T03:20:00Z"),
				},
				{
					userDid: hidden,
					showId: show,
					seasonNumber: 1,
					episodeNumber: 1,
					...record("private"),
					watchedDate: new Date("2026-03-09T05:00:00Z"),
				},
				{
					userDid: alex,
					showId: show,
					seasonNumber: 1,
					episodeNumber: 1,
					...record("no-date"),
					watchedDate: null,
				},
			],
		});
		await db.review.create({
			data: {
				userDid: alex,
				...record("review"),
				mediaType: "episode",
				mediaId: show,
				seasonNumber: 1,
				episodeNumber: 1,
				title: "Review",
				markdown: "Keep this separate",
				createdAt: new Date("2026-03-09T03:49:30Z"),
			},
		});
	});
	afterAll(async () => {
		await db.user.deleteMany({
			where: { did: { in: [viewer, alex, sam, hidden] } },
		});
		await db.show.deleteMany({ where: { showId: { in: [show, otherShow] } } });
		await db.$disconnect();
	});

	it("paginates complete bundles, counts rewatches, and preserves privacy and Circle filters", async () => {
		const first = await service.getFollowedActivityFeed(
			viewer,
			1,
			1,
			undefined,
			"day",
		);
		expect(first).toMatchObject({ total: 5, totalPages: 5, hasNextPage: true });
		expect(first.items[0].episodeWatches).toHaveLength(1);
		const second = await service.getFollowedActivityFeed(
			viewer,
			2,
			1,
			undefined,
			"day",
		);
		expect(second.items).toHaveLength(1);
		expect(second.items[0].episodeWatches).toHaveLength(8);
		expect(second.items[0].activityAt).toBe("2026-03-09T03:50:00.000Z");
		const third = await service.getFollowedActivityFeed(
			viewer,
			3,
			1,
			undefined,
			"day",
		);
		expect(third.items[0].type).toBe("review");
		expect(third.items[0].episodeWatches).toBeUndefined();
		const circle = await service.getFollowedActivityFeed(
			viewer,
			1,
			25,
			circleId,
			"day",
		);
		expect(circle.total).toBe(4);
		expect(circle.items.every((item) => item.actor.did === alex)).toBe(true);
		const legacy = await service.getFollowedActivityFeed(viewer, 1, 25);
		expect(legacy.total).toBe(12);
		expect(
			legacy.items.every((item) => item.episodeWatches === undefined),
		).toBe(true);
	});

	it("keeps tied Activities and a repeated local day in order on every page size", async () => {
		const owner = `${prefix}-ties`,
			reader = `${prefix}-reader`,
			movie = `${prefix}-movie`;
		const tied = new Date("2010-11-07T04:00:00Z");
		const createdAt = tied;
		await db.user.createMany({
			data: [owner, reader].map((did) => ({
				did,
				handle: `${did}.test`,
				timezone: "America/St_Johns",
			})),
		});
		await db.movie.create({ data: { movieId: movie, title: movie } });
		try {
			await db.follow.create({
				data: { followerDid: reader, followingDid: owner, ...record("ties") },
			});
			// St. John's clocks went from 00:01 on November 7 back to 23:01 on
			// November 6, so the two days interleave: 7, 6, 7, 6 from newest to oldest.
			await db.trackedEpisode.createMany({
				data: [
					["seventh-late", tied],
					["sixth-repeated", new Date("2010-11-07T02:40:00Z")],
					["seventh-early", new Date("2010-11-07T02:30:30Z")],
					["sixth-early", new Date("2010-11-06T03:00:00Z")],
				].map(([rkey, watchedDate], index) => ({
					id: `${prefix}-${rkey}`,
					userDid: owner,
					showId: show,
					seasonNumber: 1,
					episodeNumber: index + 1,
					...record(rkey as string),
					watchedDate: watchedDate as Date,
					createdAt,
				})),
			});
			await db.trackedMovie.createMany({
				data: ["a", "b"].map((name) => ({
					id: `${prefix}-${name}`,
					userDid: owner,
					movieId: movie,
					...record(name),
					watchedDate: tied,
					createdAt,
				})),
			});
			await db.review.create({
				data: {
					id: `${prefix}-tied`,
					userDid: owner,
					...record("tied"),
					mediaType: "show",
					mediaId: show,
					title: "Review",
					markdown: "Same moment",
					createdAt: tied,
				},
			});
			const order = async (pageSize: number, groupEpisodes?: "day") => {
				const ids: string[][] = [];
				for (let page = 1; ; page++) {
					const feed = await service.getFollowedActivityFeed(
						reader,
						page,
						pageSize,
						undefined,
						groupEpisodes,
					);
					expect(feed.total).toBe(groupEpisodes ? 5 : 7);
					for (const item of feed.items)
						ids.push(
							(item.episodeWatches ?? [item]).map((watch) =>
								watch.id.replace(`${prefix}-`, ""),
							),
						);
					if (!feed.hasNextPage) return ids;
				}
			};
			for (const pageSize of [1, 2, 3, 25]) {
				expect(await order(pageSize, "day")).toEqual([
					["review:tied"],
					["movie:b"],
					["movie:a"],
					["episode:seventh-late", "episode:seventh-early"],
					["episode:sixth-repeated", "episode:sixth-early"],
				]);
				expect((await order(pageSize)).flat()).toEqual([
					"review:tied",
					"movie:b",
					"movie:a",
					"episode:seventh-late",
					"episode:sixth-repeated",
					"episode:seventh-early",
					"episode:sixth-early",
				]);
			}
			// A page past the end answers with the last page.
			const last = await service.getFollowedActivityFeed(
				reader,
				99,
				2,
				undefined,
				"day",
			);
			expect(last).toMatchObject({ page: 3, hasNextPage: false });
			expect(last.items).toHaveLength(1);
		} finally {
			await db.user.deleteMany({ where: { did: { in: [owner, reader] } } });
			await db.movie.delete({ where: { movieId: movie } });
		}
	});

	it("keeps a bundle on its page when it gains a Watch during the read", async () => {
		const added = record("added-during-read");
		// Adds the Watch right after the first raw query of the request.
		let pending = true;
		const addAfterFirstRead = (client: object): PrismaService =>
			new Proxy(client, {
				get(target, key) {
					const value = Reflect.get(target, key);
					if (key === "$queryRaw")
						return async (query: unknown) => {
							const result = await value.call(target, query);
							if (pending) {
								pending = false;
								await db.trackedEpisode.create({
									data: {
										userDid: alex,
										showId: show,
										seasonNumber: 1,
										episodeNumber: 10,
										...added,
										watchedDate: new Date("2026-03-09T05:30:00Z"),
									},
								});
							}
							return result;
						};
					if (key === "$transaction")
						return (read: (tx: object) => unknown, options: unknown) =>
							value.call(
								target,
								(tx: object) => read(addAfterFirstRead(tx)),
								options,
							);
					return typeof value === "function" ? value.bind(target) : value;
				},
			}) as PrismaService;
		const racing = new ActivityFeedService(
			addAfterFirstRead(prisma),
			users,
			circles,
		);
		try {
			const feed = await racing.getFollowedActivityFeed(
				viewer,
				1,
				1,
				undefined,
				"day",
			);
			expect(pending).toBe(false);
			expect(feed.total).toBe(5);
			expect(feed.items).toHaveLength(1);
			expect(feed.items[0].activityAt).toBe("2026-03-09T04:01:00.000Z");
		} finally {
			await db.trackedEpisode.deleteMany({
				where: { userDid: alex, rkey: added.rkey },
			});
		}
	});
});
