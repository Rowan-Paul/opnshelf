import { NotFoundException } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	deleteFixtureOwner,
	type FixtureOwner,
	fixtureOwner,
} from "../../test/db-fixtures";
import { dbDateOf } from "../common/time";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { YearOnOpnshelfService } from "./year-on-opnshelf.service";

const url = process.env.YEAR_IN_REVIEW_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Year on Opnshelf tests require a disposable local database");

// The totals cover everyone, so use a year that no other suite writes to.
const YEAR = 1903;

describe.skipIf(!url)("Year on Opnshelf in PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url, max: 5 }),
	});
	const service = () =>
		new YearOnOpnshelfService(db as unknown as PrismaService);
	let owners: FixtureOwner[];
	let prefix: string;

	beforeEach(async () => {
		owners = ["a", "b", "c"].map((label) => fixtureOwner(`year-${label}`));
		prefix = owners[0].prefix;
		await db.user.createMany({
			data: owners.map(({ did, handle }) => ({ did, handle })),
		});
		await db.movie.createMany({
			data: ["shared", "single"].map((name) => ({
				movieId: `${prefix}-${name}`,
				title: name,
			})),
		});
		await db.show.create({
			data: { showId: `${prefix}-show`, title: "A Show" },
		});
	});
	afterEach(async () => {
		for (const { did } of owners) await deleteFixtureOwner(db, did);
		await db.movie.deleteMany({ where: { movieId: { startsWith: prefix } } });
		await db.show.deleteMany({ where: { showId: { startsWith: prefix } } });
	});
	afterAll(() => db.$disconnect());

	const watchMovie = (owner: number, name: string, at: string) =>
		db.trackedMovie.create({
			data: {
				userDid: owners[owner].did,
				movieId: `${prefix}-${name}`,
				rkey: `${name}-${at}`,
				uri: `at://${name}`,
				cid: "cid",
				watchedDate: dbDateOf(at),
			},
		});
	const watchEpisode = (owner: number, episodeNumber: number) =>
		db.trackedEpisode.create({
			data: {
				userDid: owners[owner].did,
				showId: `${prefix}-show`,
				seasonNumber: 1,
				episodeNumber,
				rkey: `e${episodeNumber}`,
				uri: "at://episode",
				cid: "cid",
				watchedDate: dbDateOf(`${YEAR}-06-0${episodeNumber}T12:00:00Z`),
			},
		});

	it("counts the year's public Watches and ranks titles by Users", async () => {
		await watchMovie(0, "shared", `${YEAR}-01-01T00:00:00Z`);
		await watchMovie(1, "shared", `${YEAR}-12-31T23:59:59Z`);
		await watchMovie(0, "single", `${YEAR}-02-01T12:00:00Z`);
		await watchMovie(0, "single", `${YEAR}-02-02T12:00:00Z`);
		await watchMovie(1, "single", `${YEAR + 1}-01-01T00:00:00Z`);
		await watchEpisode(0, 1);
		await watchEpisode(0, 2);
		await watchEpisode(1, 1);

		expect(await service().getYear(YEAR)).toEqual({
			year: YEAR,
			watchers: 2,
			movieWatches: 4,
			episodeWatches: 3,
			titleCount: 3,
			topShows: [
				expect.objectContaining({ mediaId: `${prefix}-show`, watchers: 2 }),
			],
			// One User's movie is that User's business, even when public.
			topMovies: [
				expect.objectContaining({ mediaId: `${prefix}-shared`, watchers: 2 }),
			],
		});
	});

	it("leaves private Watches out of every number", async () => {
		await watchMovie(0, "shared", `${YEAR}-01-01T12:00:00Z`);
		await watchMovie(1, "shared", `${YEAR}-01-01T12:00:00Z`);
		await watchMovie(2, "shared", `${YEAR}-01-01T12:00:00Z`);
		await db.user.updateMany({
			where: { did: { in: [owners[1].did, owners[2].did] } },
			data: { watchVisibility: "private" },
		});

		expect(await service().getYear(YEAR)).toMatchObject({
			watchers: 1,
			movieWatches: 1,
			titleCount: 1,
			topMovies: [],
		});
	});

	it("returns zeros for a year nobody watched in", async () => {
		expect(await service().getYear(YEAR)).toMatchObject({
			watchers: 0,
			movieWatches: 0,
			episodeWatches: 0,
			titleCount: 0,
		});
	});
});

describe("YearOnOpnshelfService", () => {
	const prisma = (queryRaw: ReturnType<typeof vi.fn>) =>
		new YearOnOpnshelfService({
			$queryRaw: queryRaw,
		} as unknown as PrismaService);

	it("reads a year once while it is cached, and retries after a failure", async () => {
		const query = vi
			.fn()
			.mockRejectedValueOnce(new Error("down"))
			.mockResolvedValue([]);
		const service = prisma(query);
		await expect(service.getYear(2025)).rejects.toThrow("down");
		await Promise.all([service.getYear(2025), service.getYear(2025)]);
		await service.getYear(2025);
		expect(query).toHaveBeenCalledTimes(6);
	});

	it.each([1887, 9998])("has nothing for the year %s", async (year) => {
		const query = vi.fn();
		await expect(prisma(query).getYear(year)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		expect(query).not.toHaveBeenCalled();
	});
});
