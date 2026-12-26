import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import type { BlueskyFollowsService } from "./bluesky-follows.service";
import { SocialUsersService } from "./social-users.service";

const url = process.env.SOCIAL_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Social integration tests require a local database");

describe.skipIf(!url)("Suggestions from Bluesky follows on PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const [viewer, followed, friend, other] = [
		"viewer",
		"followed",
		"friend",
		"other",
	].map((name) => fixtureOwner(`suggestions-${name}`));
	const owners = [viewer, followed, friend, other];

	beforeAll(async () => {
		await db.user.createMany({
			data: owners.map(({ did, handle }) => ({ did, handle })),
		});
		await db.follow.create({
			data: { followerDid: viewer.did, followingDid: followed.did },
		});
	});

	afterAll(async () => {
		try {
			for (const { did } of owners) await deleteFixtureOwner(db, did);
		} finally {
			await db.$disconnect();
		}
	});

	it("finds the Users among 10,000 remembered follows", async () => {
		const strangers = Array.from({ length: 9_998 }, (_, i) => `did:plc:${i}`);
		const batches = async function* () {
			yield [...strangers, followed.did, friend.did];
		};
		const service = new SocialUsersService(
			db as unknown as PrismaService,
			{ batches } as unknown as BlueskyFollowsService,
		);

		const { items } = await service.getSuggestions(viewer.did);

		expect(items.map(({ did }) => did)).toEqual([friend.did]);
	});
});
