import { randomInt } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { Prisma, PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { ShelfService } from "./shelf.service";

// Opt-in against a disposable local database; never use backend/.env.
const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Shelf integration tests require a local database");

describe.skipIf(!url)("Shelf pages on PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const service = new ShelfService(db as unknown as PrismaService);
	const { did, handle, prefix } = fixtureOwner("shelf");
	// tmdbId is globally unique; negative values never meet a real catalogue row.
	const catalogueId = -randomInt(1, 2 ** 31);
	const id = (name: string) => `${prefix}-${name}`;
	const watch = (name: string, watched: string | null, created: string) => ({
		id: id(name),
		rkey: name,
		uri: `at://${did}/${name}`,
		cid: "fixture",
		userDid: did,
		watchedDate: watched ? new Date(watched) : null,
		createdAt: new Date(created),
	});
	const episode = (
		name: string,
		show: string,
		episodeNumber: number,
		watched: string | null,
		created = "2026-04-01T00:00:00Z",
	) => ({
		...watch(name, watched, created),
		showId: id(show),
		seasonNumber: 1,
		episodeNumber,
	});
	const movie = (
		name: string,
		watched: string | null,
		created = "2026-04-01T00:00:00Z",
	) => ({ ...watch(name, watched, created), movieId: id("film") });

	beforeAll(async () => {
		await db.user.create({
			data: { did, handle, timezone: "America/New_York" },
		});
		await db.show.createMany({
			data: ["alpha", "beta"].map((name) => ({
				showId: id(name),
				title: name,
			})),
		});
		await db.season.create({
			data: {
				tmdbId: catalogueId,
				showId: id("alpha"),
				seasonNumber: 1,
				name: "Season 1",
				episodes: {
					create: {
						tmdbId: catalogueId,
						showId: id("alpha"),
						seasonNumber: 1,
						episodeNumber: 3,
						name: "The third",
						overview: "Third overview",
						stillPath: "/third.jpg",
					},
				},
			},
		});
		await db.movie.create({ data: { movieId: id("film"), title: "film" } });
		await db.trackedEpisode.createMany({
			data: [
				// March 8 in New York, the 23-hour DST day: 05:00Z up to 04:00Z.
				episode("dst-first", "alpha", 1, "2026-03-08T05:00:00Z"),
				episode("dst-tie-a", "alpha", 2, "2026-03-09T03:59:00Z"),
				episode("dst-tie-b", "alpha", 2, "2026-03-09T03:59:00Z"),
				episode("dst-next", "alpha", 3, "2026-03-09T04:00:00Z"),
				// Ties with the Movie on the watch date; only createdAt separates them.
				episode("beta-old", "beta", 1, "2026-03-09T03:59:00Z", "2026-01-01"),
				episode("undated-a", "beta", 2, null, "2026-05-02"),
				episode("undated-b", "beta", 3, null, "2026-05-01"),
			],
		});
		await db.trackedMovie.createMany({
			data: [
				movie("film-tie", "2026-03-09T03:59:00Z"),
				movie("film-undated", null, "2026-05-03"),
			],
		});
	});

	afterAll(async () => {
		await deleteFixtureOwner(db, did);
		await db.show.deleteMany({ where: { showId: { startsWith: prefix } } });
		await db.movie.deleteMany({ where: { movieId: { startsWith: prefix } } });
		await db.$disconnect();
	});

	/** Reads every page, so an entry lost or repeated between pages shows. */
	async function readShelf(
		sortOrder: "asc" | "desc",
		groupEpisodes: "day" | "show" | undefined,
		pageSize: number,
	) {
		const items = [];
		for (let page = 1, more = true; more; page++) {
			const result = await service.getUserShelf(
				did,
				page,
				pageSize,
				undefined,
				undefined,
				sortOrder,
				groupEpisodes,
				undefined,
				true,
			);
			items.push(...result.items);
			more = result.hasNextPage;
		}
		return items.map(({ id: key, data }) => [
			key.split(`${prefix}-`)[1],
			"groupedEpisodes" in data ? data.groupedEpisodes : undefined,
			data.dayKey,
			data.dayCount,
		]);
	}

	describe.each([1, 2, 50])("with %i per page", (pageSize) => {
		it("orders single Watches with undated ones last", async () => {
			const _ = undefined;
			expect(await readShelf("desc", undefined, pageSize)).toEqual([
				["dst-next", _, "2026-03-09", 1],
				["film-tie", _, "2026-03-08", 5],
				["dst-tie-b", _, "2026-03-08", 5],
				["dst-tie-a", _, "2026-03-08", 5],
				["beta-old", _, "2026-03-08", 5],
				["dst-first", _, "2026-03-08", 5],
				["film-undated", _, _, 3],
				["undated-a", _, _, 3],
				["undated-b", _, _, 3],
			]);
			expect(
				(await readShelf("asc", undefined, pageSize)).map(([name]) => name),
			).toEqual([
				"dst-first",
				"beta-old",
				"dst-tie-a",
				"dst-tie-b",
				"film-tie",
				"dst-next",
				"undated-b",
				"undated-a",
				"film-undated",
			]);
		});

		it("groups by the owner's local day", async () => {
			const _ = undefined;
			expect(await readShelf("desc", "day", pageSize)).toEqual([
				["dst-next", _, "2026-03-09", 1],
				["film-tie", _, "2026-03-08", 3],
				["dst-tie-b", 2, "2026-03-08", 3],
				["beta-old", _, "2026-03-08", 3],
				["film-undated", _, _, 2],
				["undated-a", 2, _, 2],
			]);
			expect(
				(await readShelf("asc", "day", pageSize)).map(([name]) => name),
			).toEqual([
				"beta-old",
				"dst-tie-b",
				"film-tie",
				"dst-next",
				"undated-a",
				"film-undated",
			]);
		});

		it("groups by show under its latest dated Watch", async () => {
			const _ = undefined;
			expect(await readShelf("desc", "show", pageSize)).toEqual([
				["dst-next", 3, "2026-03-09", 1],
				["film-tie", _, "2026-03-08", 2],
				["beta-old", 3, "2026-03-08", 2],
				["film-undated", _, _, 1],
			]);
		});
	});

	it.each([
		[undefined, 9, 5, ["undated-b"]],
		["day", 6, 3, ["film-undated", "undated-a"]],
		["show", 4, 2, ["beta-old", "film-undated"]],
	] as const)(
		"clamps a page past the end (grouped by %s)",
		async (mode, total, lastPage, names) => {
			const result = await service.getUserShelf(
				did,
				999,
				2,
				undefined,
				undefined,
				"desc",
				mode,
			);
			expect(result).toMatchObject({
				total,
				page: lastPage,
				totalPages: lastPage,
				hasNextPage: false,
			});
			expect(
				result.items.map((item) => item.id.split(`${prefix}-`)[1]),
			).toEqual(names);
		},
	);

	it.each(["day", "show"] as const)(
		"keeps rewatches of one Episode as a group of one Episode (by %s)",
		async (mode) => {
			const owner = fixtureOwner("shelf-rewatch");
			const showId = `${prefix}-rewatched-${mode}`;
			await db.user.create({
				data: {
					did: owner.did,
					handle: owner.handle,
					timezone: "America/New_York",
				},
			});
			try {
				await db.show.create({ data: { showId, title: "rewatched" } });
				await db.trackedEpisode.createMany({
					data: ["2026-04-02T15:00:00Z", "2026-04-02T18:00:00Z"].map(
						(watched, index) => ({
							...watch(`rewatch-${mode}-${index}`, watched, watched),
							userDid: owner.did,
							showId,
							seasonNumber: 1,
							episodeNumber: 2,
						}),
					),
				});
				const { items } = await service.getUserShelf(
					owner.did,
					1,
					20,
					undefined,
					undefined,
					"desc",
					mode,
				);
				expect(items).toHaveLength(1);
				expect(items[0]).toMatchObject({
					id: `episode:${id(`rewatch-${mode}-1`)}`,
					data: { groupedEpisodes: 1, watchCount: 2 },
				});
			} finally {
				await deleteFixtureOwner(db, owner.did);
			}
		},
	);

	it.each(["asc", "desc"] as const)(
		"never compares every Watch with every group, whatever PostgreSQL expects (%s)",
		async (sortOrder) => {
			const owner = fixtureOwner("shelf-plan");
			const showId = `${prefix}-daily-${sortOrder}`;
			const days = 1500;
			// Outdated statistics about a large account make PostgreSQL choose nested loops.
			const nestedLoops = new PrismaClient({
				adapter: new PrismaPg({
					connectionString: url,
					options: "-c enable_hashjoin=off -c enable_mergejoin=off",
				}),
			});
			await db.user.create({ data: { did: owner.did, handle: owner.handle } });
			try {
				await db.show.create({ data: { showId, title: "daily" } });
				await db.trackedEpisode.createMany({
					data: Array.from({ length: days }, (_, index) => ({
						...watch(`daily-${sortOrder}-${index}`, null, "2026-04-01"),
						watchedDate: new Date(Date.UTC(2020, 0, 1 + index, 12)),
						userDid: owner.did,
						showId,
						seasonNumber: 1,
						episodeNumber: index + 1,
					})),
				});
				const plans: unknown[] = [];
				const explaining = new Proxy(nestedLoops, {
					get: (client, key) =>
						key === "$queryRaw"
							? async (sql: Prisma.Sql) => {
									plans.push(
										await client.$queryRaw(
											Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
										),
									);
									return client.$queryRaw(sql);
								}
							: Reflect.get(client, key),
				});
				// The last page: every group is a candidate for it.
				const { items } = await new ShelfService(
					explaining as unknown as PrismaService,
				).getUserShelf(
					owner.did,
					days,
					20,
					undefined,
					undefined,
					sortOrder,
					"day",
				);
				expect(items).toHaveLength(20);
				const discarded = [
					...JSON.stringify(plans).matchAll(
						/"Rows Removed by Join Filter":(\d+)/g,
					),
				].reduce((sum, [, count]) => sum + Number(count), 0);
				// A few passes per row of the page, where all pairs would be 2,250,000.
				expect(discarded).toBeLessThan(100 * days);
			} finally {
				await nestedLoops.$disconnect();
				await deleteFixtureOwner(db, owner.did);
			}
		},
	);

	it("fills in the catalogue fields for both kinds of entry", async () => {
		const { items } = await service.getUserShelf(did, 1, 2);
		expect(items[0]).toMatchObject({
			type: "episode",
			data: {
				showId: id("alpha"),
				showTitle: "alpha",
				episodeTitle: "The third",
				overview: "Third overview",
				stillPath: "/third.jpg",
				watchCount: 1,
			},
		});
		expect(items[1]).toMatchObject({
			type: "movie",
			data: { movieId: id("film"), title: "film", watchCount: 2 },
		});
	});
});
