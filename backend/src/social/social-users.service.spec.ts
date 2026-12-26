import { BadRequestException } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { BlueskyFollowsService } from "./bluesky-follows.service";
import { SocialUsersService } from "./social-users.service";

describe("SocialUsersService", () => {
	let service: SocialUsersService;

	const prismaMock = {
		$queryRaw: vi.fn(),
		user: {
			findUnique: vi.fn(),
			findMany: vi.fn(),
		},
		follow: {
			findMany: vi.fn(),
		},
	};
	const prisma = prismaMock as unknown as PrismaService;

	const batches = vi.fn();
	const blueskyFollows = { batches } as unknown as BlueskyFollowsService;

	beforeEach(() => {
		vi.clearAllMocks();
		service = new SocialUsersService(prisma, blueskyFollows);
	});

	it("searches people without returning the viewer and ranks stronger handle matches first", async () => {
		prismaMock.$queryRaw.mockResolvedValue([
			rankedUser("did:plc:exact", "al", "Al Exact", 2, 1),
			rankedUser("did:plc:prefix", "alice", "Alice Prefix", 1, 1),
			rankedUser("did:plc:display", "bravo", "Alana Display", 99, 1),
			rankedUser("did:plc:substring", "coral", "Coral", 5, 1),
		]);
		prisma.follow.findMany = vi
			.fn()
			.mockResolvedValueOnce([{ followingDid: "did:plc:prefix" }])
			.mockResolvedValueOnce([{ followerDid: "did:plc:display" }]);

		const result = await service.searchPeople("did:plc:self", "al", 1, 10);

		expect(prismaMock.$queryRaw).toHaveBeenCalledOnce();
		expect(result.items.map((item) => item.did)).toEqual([
			"did:plc:exact",
			"did:plc:prefix",
			"did:plc:display",
			"did:plc:substring",
		]);
		expect(result.items[1]).toMatchObject({
			isFollowing: true,
			isFollowedBy: false,
		});
		expect(result.items[2]).toMatchObject({
			isFollowing: false,
			isFollowedBy: true,
		});
	});

	describe("suggestions from Bluesky follows", () => {
		const people = ["did:plc:a", "did:plc:b", "did:plc:c"];
		let following: string[];
		let pagesRead: number;

		beforeEach(() => {
			following = [];
			pagesRead = 0;
			batches.mockImplementation(async function* () {
				for (const batch of [
					["did:plc:stranger", "did:plc:b"],
					["did:plc:a", "did:plc:b", "did:plc:self"],
					["did:plc:c"],
				]) {
					pagesRead += 1;
					yield batch;
				}
			});
			// Stands in for `did = ANY(<candidates>)`.
			prismaMock.$queryRaw.mockImplementation(
				async (sql: { values: string[][] }) =>
					people.flatMap((did) =>
						sql.values[0]?.includes(did) ? [{ did }] : [],
					),
			);
			prisma.follow.findMany = vi
				.fn()
				.mockImplementation(async ({ select }) =>
					"followingDid" in select
						? following.map((followingDid) => ({ followingDid }))
						: [],
				);
			prisma.user.findMany = vi
				.fn()
				.mockImplementation(async ({ where }) =>
					people
						.filter((did) => where.did.in.includes(did))
						.map((did) => makeUser(did, did, did, 0, 0)),
				);
		});

		it("stops reading follows once enough people match", async () => {
			const result = await service.getSuggestions("did:plc:self", 2);

			expect(result.items.map((item) => item.did)).toEqual([
				"did:plc:a",
				"did:plc:b",
			]);
			expect(pagesRead).toBe(2);
		});

		it("leaves out someone followed since the previous visit", async () => {
			await service.getSuggestions("did:plc:self");
			following = ["did:plc:a"];

			const result = await service.getSuggestions("did:plc:self");

			expect(result.items.map((item) => item.did)).toEqual([
				"did:plc:b",
				"did:plc:c",
			]);
		});

		it("suggests someone who joined since the previous visit", async () => {
			const joined = people.pop() as string;
			await service.getSuggestions("did:plc:self");
			people.push(joined);

			const result = await service.getSuggestions("did:plc:self");

			expect(result.items.map((item) => item.did)).toContain(joined);
		});
	});

	it("rejects search queries shorter than two characters after trimming", async () => {
		await expect(service.searchPeople("did:plc:self", " @a ")).rejects.toThrow(
			BadRequestException,
		);
		expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
	});

	it("builds cards without relationship lookups for anonymous viewers", async () => {
		prisma.user.findMany = vi
			.fn()
			.mockResolvedValue([makeUser("did:plc:a", "a", "A", 4, 2)]);

		const cards = await service.buildSocialUserCards(
			["did:plc:a", "did:plc:a", "did:plc:missing"],
			null,
		);

		expect(prisma.follow.findMany).not.toHaveBeenCalled();
		expect([...cards.keys()]).toEqual(["did:plc:a"]);
		expect(cards.get("did:plc:a")).toEqual({
			did: "did:plc:a",
			handle: "a",
			displayName: "A",
			avatar: null,
			followersCount: 4,
			followingCount: 2,
			isFollowing: false,
			isFollowedBy: false,
		});
	});

	it("normalises handles before looking users up", async () => {
		prisma.user.findUnique = vi
			.fn()
			.mockResolvedValue({ did: "did:plc:target", handle: "target" });

		await expect(service.findUserByHandle(" @Target ")).resolves.toEqual({
			did: "did:plc:target",
			handle: "target",
		});
		expect(prisma.user.findUnique).toHaveBeenCalledWith({
			where: { handle: "target" },
			select: { did: true, handle: true },
		});
	});
});

function makeUser(
	did: string,
	handle: string,
	displayName: string,
	followers: number,
	following: number,
) {
	return {
		did,
		handle,
		displayName,
		avatar: null,
		_count: {
			followers,
			following,
		},
	};
}

function rankedUser(
	did: string,
	handle: string,
	displayName: string,
	followersCount: number,
	followingCount: number,
) {
	return {
		did,
		handle,
		displayName,
		avatar: null,
		followersCount,
		followingCount,
	};
}
