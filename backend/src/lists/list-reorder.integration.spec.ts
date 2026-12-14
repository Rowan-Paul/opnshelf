import { ConflictException } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, describe, expect, it } from "vitest";
import { deleteFixtureOwner, fixtureOwner } from "../../test/db-fixtures";
import { PrismaClient } from "../generated/client";
import type { MoviesService } from "../movies/movies.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ContentPrivacyCoordinator } from "../privacy/content-privacy-coordinator";
import type { ShowsService } from "../shows/shows.service";
import { ListsService } from "./lists.service";

const url = process.env.LISTS_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("List tests require a disposable local database");

describe.skipIf(!url)("List reorder transaction", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const { did, handle } = fixtureOwner("list-reorder");

	afterAll(async () => {
		try {
			await deleteFixtureOwner(db, did);
		} finally {
			await db.$disconnect();
		}
	});

	it("rolls back every surviving position when an item disappears", async () => {
		await db.user.create({ data: { did, handle } });
		const list = await db.list.create({
			data: {
				userDid: did,
				name: "Test",
				slug: "test",
				rkey: "test",
				uri: `at://${did}/xyz.opnshelf.list/test`,
				items: {
					create: ["a", "b", "c"].map((rkey, position) => ({
						userDid: did,
						rkey,
						uri: `at://${did}/xyz.opnshelf.list.item/${rkey}`,
						mediaType: "movie" as const,
						mediaId: String(position + 1),
						position,
					})),
				},
			},
			include: {
				items: {
					orderBy: { position: "asc" },
					select: { id: true, position: true },
				},
			},
		});
		const [a, b, c] = list.items;
		// Commit a separate deletion after the validation read sees all three IDs.
		const client = db.$extends({
			query: {
				listItem: {
					async findMany({ args, query }) {
						const rows = await query(args);
						await db.listItem.delete({ where: { id: b.id } });
						return rows;
					},
				},
			},
		});
		const service = new ListsService(
			client as unknown as PrismaService,
			{} as MoviesService,
			{} as ShowsService,
			{} as ContentPrivacyCoordinator,
		);
		await expect(
			service.reorderListItems(did, list.slug, [c.id, b.id, a.id]),
		).rejects.toThrow(ConflictException);
		expect(
			await db.listItem.findMany({
				where: { listId: list.id },
				orderBy: { position: "asc" },
				select: { id: true, position: true },
			}),
		).toEqual([a, c]);
	});
});
