import { PrismaPg } from "@prisma/adapter-pg";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { parseEnvironment } from "../config/env.schema";
import { dbDateFromNow, dbDateOf } from "../common/time";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { AchievementsService } from "./achievements.service";
import { ACHIEVEMENTS } from "./catalogue";

// Opt-in against a disposable local database; never use backend/.env.
const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Achievement integration tests require a local database");

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!url)("Achievements on PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const service = new AchievementsService(
		db as unknown as PrismaService,
		parseEnvironment({}),
	);
	let owner: ReturnType<typeof fixtureOwner>;
	let nextId = 0;
	const record = () => {
		const rkey = `r${++nextId}`;
		return { rkey, uri: `at://${owner.did}/${rkey}`, cid: "fixture" };
	};

	const createUser = (data: object = {}) =>
		db.user.create({ data: { did: owner.did, handle: owner.handle, ...data } });

	/** Watches for `count` different movies, dated or with No date. */
	async function watchMovies(count: number, watchedDate: Date | null = null) {
		const ids = Array.from(
			{ length: count },
			() => `${owner.prefix}-m${++nextId}`,
		);
		await db.movie.createMany({
			data: ids.map((movieId) => ({ movieId, title: movieId })),
		});
		await db.trackedMovie.createMany({
			data: ids.map((movieId) => ({
				...record(),
				userDid: owner.did,
				movieId,
				watchedDate,
			})),
		});
		return ids;
	}

	/** A Season whose episodes aired unless listed otherwise. */
	async function season(
		seasonNumber: number,
		airDates: (Date | null)[],
		episodeCount = airDates.length,
	) {
		const showId = `${owner.prefix}-show`;
		await db.show.upsert({
			where: { showId },
			create: { showId, title: "Show" },
			update: {},
		});
		const tmdbId = () => Math.floor(Math.random() * 2_000_000_000);
		await db.season.create({
			data: {
				tmdbId: tmdbId(),
				showId,
				seasonNumber,
				name: `Season ${seasonNumber}`,
				episodeCount,
				episodes: {
					create: airDates.map((airDate, index) => ({
						tmdbId: tmdbId(),
						showId,
						seasonNumber,
						episodeNumber: index + 1,
						name: "Episode",
						airDate,
					})),
				},
			},
		});
		return (episodeNumber: number) =>
			db.trackedEpisode.create({
				data: {
					...record(),
					userDid: owner.did,
					showId,
					seasonNumber,
					episodeNumber,
				},
			});
	}

	async function values(viewer = owner.did) {
		const { items } = await service.getByHandle(owner.handle, viewer);
		return Object.fromEntries(items.map((item) => [item.key, item.value]));
	}
	const unlockedKeys = async (viewer?: string) =>
		(await service.getByHandle(owner.handle, viewer)).items.flatMap((item) =>
			item.tiers.filter((tier) => tier.unlocked).map((tier) => tier.key),
		);
	const checkedKeys = async () =>
		(await service.check(owner.did)).unlocks.map((unlock) => unlock.key);

	beforeEach(() => {
		owner = fixtureOwner("achievements");
	});
	afterEach(async () => {
		await deleteFixtureOwner(db, owner.did);
		await db.movie.deleteMany({
			where: { movieId: { startsWith: owner.prefix } },
		});
		await db.show.deleteMany({
			where: { showId: { startsWith: owner.prefix } },
		});
	});
	afterAll(() => db.$disconnect());

	it("counts different movies, with or without a date, and not rewatches", async () => {
		await createUser();
		const [movieId] = await watchMovies(2);
		await watchMovies(1, dbDateFromNow(-DAY));
		await db.trackedMovie.create({
			data: { ...record(), userDid: owner.did, movieId },
		});
		expect((await values()).movies).toBe(3);
	});

	it("unlocks exactly on the threshold", async () => {
		await createUser();
		await watchMovies(9);
		expect(await checkedKeys()).toEqual([]);
		await watchMovies(1);
		const { unlocks } = await service.check(owner.did);
		expect(unlocks).toMatchObject([
			{
				key: "opening-night",
				achievement: "movies",
				requirement: "Watch 10 different movies",
				unlocked: true,
				public: true,
			},
		]);
		expect(unlocks[0].unlockedAt).toEqual(expect.any(String));
	});

	it("keeps an unlock and its date after Watches are removed, and announces it once", async () => {
		await createUser();
		await watchMovies(10);
		const [unlock] = (await service.check(owner.did)).unlocks;
		await db.trackedMovie.deleteMany({ where: { userDid: owner.did } });
		expect(await checkedKeys()).toEqual([]);
		await watchMovies(10);
		expect(await checkedKeys()).toEqual([]);

		const { items } = await service.getByHandle(owner.handle, owner.did);
		expect(items[0].tiers[0]).toMatchObject({
			unlocked: true,
			unlockedAt: unlock.unlockedAt,
		});
	});

	it("gives simultaneous checks one unlock and one announcement", async () => {
		await createUser();
		await watchMovies(10);
		const results = await Promise.all(
			Array.from({ length: 5 }, () => checkedKeys()),
		);
		expect(results.flat()).toEqual(["opening-night"]);
		expect(
			await db.achievementUnlock.count({ where: { userDid: owner.did } }),
		).toBe(1);
	});

	it("unlocks history from before Achievements without a date, then dates new unlocks", async () => {
		await createUser({ achievementsStartedAt: null });
		await watchMovies(10);
		const first = (await service.check(owner.did)).unlocks;
		expect(first).toMatchObject([{ key: "opening-night", unlockedAt: null }]);
		await watchMovies(40);
		const second = (await service.check(owner.did)).unlocks;
		expect(second).toMatchObject([
			{ key: "regular", unlockedAt: expect.any(String) },
		]);
	});

	it("counts a season only when its whole catalogue aired and is watched", async () => {
		await createUser();
		const aired = dbDateFromNow(-DAY);
		const complete = await season(1, [aired, aired]);
		await complete(1);
		expect((await values()).seasons).toBe(0);
		await complete(2);
		// Rewatches must not make up for missing episodes.
		await complete(2);
		expect((await values()).seasons).toBe(1);

		const airing = await season(2, [aired, dbDateFromNow(DAY)]);
		await airing(1);
		await airing(2);
		const undatedEpisode = await season(3, [aired, null]);
		await undatedEpisode(1);
		await undatedEpisode(2);
		const missingFromCatalogue = await season(4, [aired], 2);
		await missingFromCatalogue(1);
		await missingFromCatalogue(2);
		const specials = await season(0, [aired]);
		await specials(1);
		expect(await values()).toMatchObject({ seasons: 1, episodes: 9 });
	});

	it("does not let Watches outside the catalogue complete a season", async () => {
		await createUser();
		const aired = dbDateFromNow(-DAY);
		// Two Watches for two episodes, but one is for an episode that was removed.
		const replaced = await season(1, [aired, aired]);
		await replaced(1);
		await replaced(3);
		// The stored count is lower than the number of stored episodes.
		const countTooLow = await season(2, [aired, aired], 1);
		await countTooLow(1);
		await countTooLow(2);
		const noCount = await season(3, [aired], 0);
		await noCount(1);
		expect((await values()).seasons).toBe(0);
		// More Watches than episodes still complete the season.
		await replaced(2);
		expect((await values()).seasons).toBe(1);
	});

	it("checks only Achievements with a tier left to unlock", async () => {
		await createUser();
		const storeTiers = (key: string, count?: number) =>
			db.achievementUnlock.createMany({
				data: (ACHIEVEMENTS.find((item) => item.key === key)?.tiers ?? [])
					.slice(0, count)
					.map((tier) => ({ userDid: owner.did, tier: tier.key })),
			});
		await storeTiers("ratings");
		await storeTiers("movies", 1);
		await db.achievementUnlock.updateMany({
			where: { userDid: owner.did },
			data: { announcedAt: dbDateFromNow(-DAY) },
		});
		await watchMovies(50);

		const countRatings = vi.spyOn(db.rating, "count");
		try {
			expect(await checkedKeys()).toEqual(["regular"]);
			expect(countRatings).not.toHaveBeenCalled();
			// The owner's own profile still shows every value.
			expect(await values()).toMatchObject({ movies: 50, ratings: 0 });
			expect(countRatings).toHaveBeenCalledOnce();
		} finally {
			countRatings.mockRestore();
		}
	});

	it("finds the longest streak in the owner's timezone, across a missed day", async () => {
		await createUser({ timezone: "America/New_York" });
		for (const watchedAt of [
			// 1, 2 and 3 March in New York; the last is 4 March in UTC.
			"2026-03-01T15:00:00Z",
			"2026-03-02T15:00:00Z",
			"2026-03-04T03:00:00Z",
			// 4 March is missed; 5 and 6 March follow.
			"2026-03-05T15:00:00Z",
			"2026-03-06T15:00:00Z",
		])
			await watchMovies(1, dbDateOf(watchedAt));
		await watchMovies(1, null);
		await watchMovies(1, dbDateFromNow(3 * DAY));
		expect((await values()).streak).toBe(3);
		expect(await checkedKeys()).toEqual(["three-night-run"]);
	});

	it("counts Reviews and Ratings", async () => {
		await createUser();
		await db.review.create({
			data: {
				...record(),
				userDid: owner.did,
				mediaType: "movie",
				mediaId: "1",
				title: "Review",
				markdown: "Text",
			},
		});
		await db.rating.createMany({
			data: Array.from({ length: 10 }, (_, index) => ({
				...record(),
				userDid: owner.did,
				mediaType: "movie" as const,
				mediaId: String(index),
				rating: 8,
			})),
		});
		expect(await checkedKeys()).toEqual(["first-word", "first-impression"]);
	});

	it("hides Watch-based Achievements of a Private Shelf from everyone but the owner", async () => {
		await createUser({ watchVisibility: "private" });
		await watchMovies(10);
		const [unlock] = (await service.check(owner.did)).unlocks;
		expect(unlock.public).toBe(false);

		for (const viewer of [undefined, "did:plc:someone-else"]) {
			const { items } = await service.getByHandle(owner.handle, viewer);
			expect(items.map((item) => item.key)).toEqual(["reviews", "ratings"]);
			expect(items.every((item) => item.value === undefined)).toBe(true);
		}
		expect(await unlockedKeys(owner.did)).toEqual(["opening-night"]);
	});

	it("hides them while a Watch Privacy Migration runs", async () => {
		await createUser();
		const job = await db.backgroundJob.create({
			data: { type: "watch_privacy", userDid: owner.did, status: "running" },
		});
		await db.watchPrivacyMigration.create({
			data: {
				jobId: job.id,
				userDid: owner.did,
				sourceVisibility: "public",
				targetVisibility: "private",
			},
		});
		const { items } = await service.getByHandle(owner.handle);
		expect(items.map((item) => item.key)).toEqual(["reviews", "ratings"]);
	});

	it("shows unlocks but no progress on a Public Shelf, and never unlocks by reading", async () => {
		await createUser();
		await watchMovies(10);
		expect(await unlockedKeys()).toEqual([]);
		await service.check(owner.did);
		expect(await unlockedKeys()).toEqual(["opening-night"]);
		const { items } = await service.getByHandle(`@${owner.handle}`);
		expect(items).toHaveLength(6);
		expect(items[0].value).toBeUndefined();
	});

	it("rejects an unknown User", async () => {
		await expect(service.getByHandle("nobody.invalid")).rejects.toThrow(
			"User not found",
		);
	});
});
