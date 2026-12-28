import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { PrismaClient } from "../generated/client";
import type { PosterColorsService } from "../movies/poster-colors.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { BlogMirrorService } from "../reviews/blog-mirror.service";
import type { BlueskyCrossPostService } from "../reviews/bluesky-cross-post.service";
import type { ReviewLikesService } from "../reviews/review-likes.service";
import { ReviewMediaService } from "../reviews/review-media.service";
import { ReviewsService } from "../reviews/reviews.service";
import { ShelfService } from "../shelf/shelf.service";
import { ShowCatalogueService } from "../shows/show-catalogue.service";
import type { ShowsTmdbService } from "../shows/shows-tmdb.service";
import { BlueskyFollowsService } from "../social/bluesky-follows.service";
import { SocialUsersService } from "../social/social-users.service";
import { UsersService } from "../users/users.service";

const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Relation count tests require a disposable local database");

/** Relation counts must be right, and must read only the rows on the page:
 * an unfiltered Prisma `_count` groups the whole related table. */
describe.skipIf(!url)("Relation counts", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
		log: [{ emit: "event", level: "query" }],
	});
	let queries: string[] = [];
	db.$on("query", (event) => queries.push(event.query));
	const prisma = db as unknown as PrismaService;

	const social = new SocialUsersService(prisma, new BlueskyFollowsService());
	const reviews = new ReviewsService(
		prisma,
		new ReviewMediaService(prisma),
		{} as BlogMirrorService,
		{} as BlueskyCrossPostService,
		{} as ReviewLikesService,
	);
	const users = new UsersService(
		prisma,
		...([{}, {}, {}, {}] as unknown as [never, never, never, never]),
		new ShelfService(prisma),
		{} as never,
		{} as never,
		{} as never,
	);
	const catalogue = new ShowCatalogueService(
		prisma,
		{} as PosterColorsService,
		{} as ShowsTmdbService,
	);

	const [alex, sam, robin, lonely, aaron] = [
		"alex",
		"sam",
		"robin",
		"lonely",
		"aaron",
	].map((name) => fixtureOwner(`relation-counts-${name}`));
	const owners = [alex, sam, robin, lonely, aaron];
	const reviewDays = [1, 1, 2, 2, 3];
	const { prefix } = alex;
	const media = { mediaType: "movie" as const, mediaId: `${prefix}-movie` };
	const reviewId = (owner: { prefix: string }) => `${owner.prefix}-review`;
	const showId = `${prefix}-show`;
	const tmdbBase = Math.floor(Math.random() * 1_000_000_000) + 1_000_000_000;

	beforeAll(async () => {
		await db.user.createMany({
			data: owners.map(({ did, handle }) => ({ did, handle })),
		});
		await db.follow.createMany({
			data: [
				[alex, sam],
				[robin, sam],
				[sam, alex],
			].map(([follower, following]) => ({
				followerDid: follower.did,
				followingDid: following.did,
			})),
		});
		// alex: 1 like, sam: 2 likes, the rest none. robin and lonely tie on date;
		// aaron is newest but has the lowest id, so only the date puts it first.
		const record = (key: string) => ({ rkey: key, uri: key, cid: "c" });
		await db.review.createMany({
			data: owners.map((owner, index) => ({
				...media,
				...record("review"),
				id: reviewId(owner),
				userDid: owner.did,
				title: "Review",
				markdown: "Text",
				createdAt: new Date(`2024-01-0${reviewDays[index]}`),
			})),
		});
		await db.reviewLike.createMany({
			data: [
				[robin, alex],
				[alex, sam],
				[robin, sam],
			].map(([liker, author]) => ({
				...record(author.prefix),
				userDid: liker.did,
				reviewId: reviewId(author),
			})),
		});
		await db.show.create({ data: { showId, title: "Show" } });
		for (const [seasonNumber, episodes] of [
			[0, 1],
			[1, 3],
			[2, 0],
		])
			await db.season.create({
				data: {
					tmdbId: tmdbBase + seasonNumber,
					showId,
					seasonNumber,
					name: `Season ${seasonNumber}`,
					episodes: {
						create: Array.from({ length: episodes }, (_, index) => ({
							tmdbId: tmdbBase + 100 * (seasonNumber + 1) + index,
							showId,
							seasonNumber,
							episodeNumber: index + 1,
							name: `Episode ${index + 1}`,
						})),
					},
				},
			});
	});

	afterAll(async () => {
		try {
			for (const { did } of owners) await deleteFixtureOwner(db, did);
			await db.show.deleteMany({ where: { showId } });
		} finally {
			await db.$disconnect();
		}
	});

	beforeEach(() => {
		queries = [];
	});

	const expectNoWholeTableCount = () => {
		// Each count is a joined subquery; it must name the rows it counts.
		const counts = queries.flatMap(
			(sql) => sql.match(/JOIN \(SELECT .*? GROUP BY/g) ?? [],
		);
		expect(counts.length).toBeGreaterThan(0);
		expect(counts.filter((sql) => !/ WHERE .*\$\d/.test(sql))).toEqual([]);
	};

	it("counts followers and following on User cards and Activity actors", async () => {
		const dids = owners.map(({ did }) => did);
		const expected = [
			{ did: alex.did, followersCount: 1, followingCount: 1 },
			{ did: sam.did, followersCount: 2, followingCount: 1 },
			{ did: robin.did, followersCount: 0, followingCount: 1 },
			{ did: lonely.did, followersCount: 0, followingCount: 0 },
			{ did: aaron.did, followersCount: 0, followingCount: 0 },
		];
		const cards = await social.buildSocialUserCards(dids, null);
		const actors = await social.buildSocialActorMap(dids);
		expect(dids.map((did) => cards.get(did))).toMatchObject(expected);
		expect(dids.map((did) => actors.get(did))).toMatchObject(expected);
		expectNoWholeTableCount();
	});

	it("counts followers, following and Reviews on a profile", async () => {
		await expect(
			users.getPublicProfileByHandle(sam.handle),
		).resolves.toMatchObject({
			followersCount: 2,
			followingCount: 1,
			reviewsCount: 1,
		});
		await expect(
			users.getPublicProfileByHandle(lonely.handle),
		).resolves.toMatchObject({
			followersCount: 0,
			followingCount: 0,
			reviewsCount: 1,
		});
		expectNoWholeTableCount();
	});

	it("counts likes on a User's Reviews", async () => {
		const page = await reviews.getUserReviews(sam.did, 1, 20, alex.did);
		expect(page.items).toMatchObject([{ likeCount: 2, hasLiked: true }]);
		expectNoWholeTableCount();
	});

	it("orders media Reviews by likes, then date, then id, across pages", async () => {
		const tied = [reviewId(robin), reviewId(lonely)].sort().reverse();
		const expected = [reviewId(sam), reviewId(alex), reviewId(aaron), ...tied];
		const seen: { id: string; likeCount: number }[] = [];
		for (const page of [1, 2, 3, 4, 5])
			seen.push(
				...(await reviews.getMediaReviews({ ...media, page, pageSize: 1 }))
					.items,
			);
		expect(seen.map((review) => review.id)).toEqual(expected);
		expect(seen.map((review) => review.likeCount)).toEqual([2, 1, 0, 0, 0]);
		expectNoWholeTableCount();
	});

	it("counts likes on a pinned Review and an author's own Reviews", async () => {
		const pinned = await reviews.getMediaReviews({
			...media,
			pageSize: 1,
			pinnedReviewId: reviewId(alex),
		});
		expect(pinned.items).toMatchObject([
			{ id: reviewId(alex), likeCount: 1 },
			{ id: reviewId(sam), likeCount: 2 },
		]);
		const own = await reviews.getMediaReviews({
			...media,
			authorDid: alex.did,
		});
		expect(own.items).toMatchObject([{ id: reviewId(alex), likeCount: 1 }]);
		expectNoWholeTableCount();
	});

	it("counts Episodes per Season, zero included", async () => {
		const seasons = await catalogue.getLocalSeasons(showId);
		expect(
			seasons.map((season) => [season.seasonNumber, season._count.episodes]),
		).toEqual([
			[1, 3],
			[2, 0],
		]);
		expectNoWholeTableCount();
	});
});
