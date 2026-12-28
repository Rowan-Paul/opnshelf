import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { dbDateFromNow, dbDateOf } from "../common/time";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import type { ShowCatalogueService } from "./show-catalogue.service";
import { ShowProgressService } from "./show-progress.service";
import type { ShowsTmdbService } from "./shows-tmdb.service";

const url = process.env.SHOWS_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Show tests require a disposable local database");

const DAY = 24 * 60 * 60 * 1000;
const aired = dbDateOf("2024-01-01");

type Watch = [season: number, episode: number, date: string | null];

describe.skipIf(!url)("Show progress queries", () => {
	const pool = new Pool({ connectionString: url });
	const query = vi.spyOn(pool, "query");
	const db = new PrismaClient({ adapter: new PrismaPg(pool) });
	const { did, handle, prefix } = fixtureOwner("show-progress");
	const service = new ShowProgressService(
		db as unknown as PrismaService,
		{
			ensureShowHasColors: vi.fn().mockResolvedValue(null),
		} as unknown as ShowCatalogueService,
		{
			getUpNextAvailability: vi.fn().mockResolvedValue({ results: {} }),
		} as unknown as ShowsTmdbService,
	);
	const id = (name: string) => `${prefix}-${name}`;
	const name = (showId: string) => showId.slice(prefix.length + 1);
	// tmdbId is unique per table and shared with parallel suites.
	let tmdbId = 1_500_000_000 + Math.floor(Math.random() * 100_000_000);
	let sequence = 0;

	/** Episodes default to three aired ones in Season 1; Watches insert in order. */
	async function show(
		title: string,
		watches: Watch[],
		episodes: Array<[number, number, Date | null]> = [1, 2, 3].map(
			(episode) => [1, episode, aired],
		),
	) {
		const showId = id(title);
		await db.show.create({
			data: { showId, title, colors: { primary: "#112233" } },
		});
		for (const seasonNumber of new Set(episodes.map(([season]) => season)))
			await db.season.create({
				data: {
					tmdbId: tmdbId++,
					showId,
					seasonNumber,
					name: `Season ${seasonNumber}`,
					episodes: {
						create: episodes
							.filter(([season]) => season === seasonNumber)
							.map(([, episodeNumber, airDate]) => ({
								tmdbId: tmdbId++,
								showId,
								seasonNumber,
								episodeNumber,
								name: `S${seasonNumber}E${episodeNumber}`,
								airDate,
							})),
					},
				},
			});
		await db.trackedEpisode.createMany({
			data: watches.map(([seasonNumber, episodeNumber, date]) => {
				const rkey = String(sequence++);
				return {
					userDid: did,
					rkey,
					uri: `at://${did}/xyz.opnshelf.episode/${rkey}`,
					cid: "c",
					showId,
					seasonNumber,
					episodeNumber,
					watchedDate: date === null ? null : dbDateOf(date),
					createdAt: dbDateFromNow(sequence * 1000),
				};
			}),
		});
	}

	async function upNext(title: string) {
		const { items } = await service.getUserUpNext(
			did,
			1,
			8,
			"lastWatched",
			"desc",
			id(title),
		);
		const [item] = items;
		return (
			item && {
				last: [item.lastWatched.seasonNumber, item.lastWatched.episodeNumber],
				next: [item.nextEpisode.seasonNumber, item.nextEpisode.episodeNumber],
				progress: [item.episodesWatched, item.totalEpisodes],
			}
		);
	}

	beforeAll(async () => {
		await db.user.create({ data: { did, handle } });
		// A rewatch of S1E1 is newer than the furthest Episode, and counts once.
		await show("rewatch", [
			[1, 1, "2025-01-01"],
			[1, 2, "2025-01-02"],
			[1, 1, "2025-06-01"],
		]);
		// One date for a whole bulk add, inserted out of order (#633).
		await show("bulk", [
			[1, 2, "2025-05-01"],
			[1, 1, "2025-05-01"],
		]);
		// An undated Watch is logged last and further on, but never the anchor.
		await show("undated-later", [
			[1, 1, "2025-04-01"],
			[1, 2, null],
		]);
		await show("undated-only", [[1, 1, null]]);
		await show(
			"specials",
			[
				[1, 1, "2025-03-01"],
				[0, 1, "2025-09-01"],
			],
			[
				[0, 1, aired],
				[0, 2, aired],
				[1, 1, aired],
				[1, 2, aired],
			],
		);
		await show("only-specials", [[0, 1, "2025-02-01"]]);
		await show(
			"unaired",
			[[1, 1, "2025-02-02"]],
			[
				[1, 1, aired],
				[1, 2, null],
				[1, 3, dbDateFromNow(DAY)],
			],
		);
		// S1E2 has no air date, so Up Next skips to the next Season.
		await show(
			"season-break",
			[[1, 1, "2025-02-03"]],
			[
				[1, 1, aired],
				[1, 2, null],
				[2, 1, dbDateFromNow(-DAY)],
			],
		);
		await show(
			"caught-up",
			[1, 2, 3].map((episode) => [1, episode, "2025-02-04"]),
		);
		// Everything watched, so a rewatch of S1E1 does not bring S1E2 back.
		await show("finished-rewatch", [
			[1, 1, "2025-01-03"],
			[1, 2, "2025-01-04"],
			[1, 3, "2025-01-05"],
			[1, 1, "2025-01-06"],
		]);
		await show("no-catalogue", [[1, 1, "2025-02-05"]], []);
	});

	afterAll(async () => {
		try {
			await deleteFixtureOwner(db, did);
			await db.show.deleteMany({
				where: { showId: { startsWith: prefix } },
			});
		} finally {
			await db.$disconnect();
			await pool.end();
		}
	});

	it.each([
		["rewatch", { last: [1, 1], next: [1, 2], progress: [2, 3] }],
		["bulk", { last: [1, 2], next: [1, 3], progress: [2, 3] }],
		["undated-later", { last: [1, 1], next: [1, 2], progress: [2, 3] }],
		["undated-only", { last: [1, 1], next: [1, 2], progress: [1, 3] }],
		["specials", { last: [1, 1], next: [1, 2], progress: [1, 2] }],
		["season-break", { last: [1, 1], next: [2, 1], progress: [1, 2] }],
		["only-specials", undefined],
		["unaired", undefined],
		["caught-up", undefined],
		["finished-rewatch", undefined],
		["no-catalogue", undefined],
	])("finds the next Episode for %s", async (title, expected) => {
		await expect(upNext(title)).resolves.toEqual(expected);
	});

	it("lists undated Shows last", async () => {
		const { items } = await service.getUserUpNext(did);
		expect(items.map(({ showId }) => name(showId))).toEqual([
			"rewatch",
			"bulk",
			"undated-later",
			"specials",
			"season-break",
			"undated-only",
		]);
	});

	it("counts every Watch per Show, newest Show first and undated last", async () => {
		const shows = await service.getUserShows(did);
		expect(
			shows.map((row) => [name(row.showId), row.episodeWatchCount]),
		).toEqual([
			["specials", 2],
			["rewatch", 3],
			["bulk", 2],
			["undated-later", 2],
			["no-catalogue", 1],
			["caught-up", 3],
			["season-break", 1],
			["unaired", 1],
			["only-specials", 1],
			["finished-rewatch", 4],
			["undated-only", 1],
		]);
		expect(shows[1]).toMatchObject({
			watchedDate: dbDateOf("2025-06-01"),
			show: {
				showId: id("rewatch"),
				title: "rewatch",
				colors: { primary: "#112233" },
			},
		});
		expect(shows.at(-1)?.watchedDate).toBeNull();
		await expect(service.getUserShows(id("nobody"))).resolves.toEqual([]);
	});

	it("covers every watched Show in the release calendar", async () => {
		const { items } = await service.getUserReleaseCalendar(did, {
			startDate: "2024-01-01",
			endDate: "2024-01-01",
		});
		expect(new Set(items.map(({ showId }) => name(showId ?? "")))).toEqual(
			new Set([
				"rewatch",
				"bulk",
				"undated-later",
				"undated-only",
				"specials",
				"only-specials",
				"unaired",
				"season-break",
				"caught-up",
				"finished-rewatch",
			]),
		);
	});

	it("reads no more rows from Postgres when Watches pile up", async () => {
		const reads = [
			() => service.getUserUpNext(did),
			() => service.getUserShows(did),
			() => service.getUserReleaseCalendar(did),
		];
		// Counted at the driver: Prisma drops duplicates after loading them.
		const rowsPerRead = async () => {
			const counts: number[] = [];
			for (const read of reads) {
				query.mockClear();
				await read();
				const results: Array<{ rows: unknown[] }> = await Promise.all(
					query.mock.results.map(({ value }) => value),
				);
				counts.push(results.reduce((sum, { rows }) => sum + rows.length, 0));
			}
			return counts;
		};
		const before = await rowsPerRead();
		expect(before.every((count) => count > 0)).toBe(true);
		await show(
			"binge",
			Array.from({ length: 50 }, () => [1, 1, "2025-02-06"]),
			[],
		);
		const [upNextRows, showRows, calendarRows] = await rowsPerRead();
		// One more Show, not fifty more Watches.
		expect(upNextRows).toBe(before[0]);
		expect(showRows - before[1]).toBeLessThanOrEqual(2);
		expect(calendarRows - before[2]).toBeLessThanOrEqual(1);
	});
});
