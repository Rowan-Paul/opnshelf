import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe.skipIf(!url)("List summaries", () => {
	// Counts the rows PostgreSQL sends to Node, which Prisma trims afterwards.
	const pool = new Pool({ connectionString: url });
	let rowsRead = 0;
	const query = pool.query.bind(pool) as (
		...args: unknown[]
	) => Promise<{ rows: unknown[] }>;
	pool.query = (async (...args: unknown[]) => {
		const result = await query(...args);
		rowsRead += result.rows.length;
		return result;
	}) as unknown as typeof pool.query;
	const db = new PrismaClient({ adapter: new PrismaPg(pool) });
	const { did, handle, prefix } = fixtureOwner("list-summaries");
	const media = (name: string) => `${prefix}-${name}`;
	const early = new Date("2024-01-01T00:00:00Z");
	const late = new Date("2024-01-02T00:00:00Z");

	type Item = {
		id: string;
		movieId?: string;
		showId?: string;
		position: number;
		createdAt: Date;
	};
	const createList = (slug: string, items: Item[]) =>
		db.list.create({
			data: {
				userDid: did,
				name: slug,
				slug,
				rkey: slug,
				uri: `at://${did}/xyz.opnshelf.list/${slug}`,
				items: {
					create: items.map(({ id, ...item }) => ({
						...item,
						id: `${prefix}-${slug}-${id}`,
						userDid: did,
						rkey: `${slug}-${id}`,
						uri: `at://${did}/xyz.opnshelf.list.item/${slug}-${id}`,
						mediaType: item.showId ? ("episode" as const) : ("movie" as const),
						mediaId: item.showId ?? item.movieId ?? id,
						seasonNumber: item.showId ? 1 : 0,
						episodeNumber: item.showId ? 1 : 0,
					})),
				},
			},
		});

	const service = new ListsService(
		db as unknown as PrismaService,
		{} as MoviesService,
		{} as ShowsService,
		{} as ContentPrivacyCoordinator,
	);

	beforeAll(async () => {
		await db.user.create({ data: { did, handle } });
		await db.movie.createMany({
			data: ["a", "b", "c", "none"].map((name) => ({
				movieId: media(name),
				title: name,
				posterPath: name === "none" ? null : `/${name}.jpg`,
			})),
		});
		await db.show.create({
			data: { showId: media("show"), title: "show", posterPath: "/show.jpg" },
		});
	});

	afterAll(async () => {
		try {
			await deleteFixtureOwner(db, did);
			const owned = { startsWith: prefix };
			await db.movie.deleteMany({ where: { movieId: owned } });
			await db.show.deleteMany({ where: { showId: owned } });
		} finally {
			await db.$disconnect();
			await pool.end();
		}
	});

	const a = { movieId: media("a") };
	const b = { movieId: media("b") };
	const c = { movieId: media("c") };
	it.each<[string, Item[], string | undefined]>([
		[
			"lowest position, whatever was added first",
			[
				{ id: "1", ...a, position: 1, createdAt: early },
				{ id: "2", ...b, position: 0, createdAt: late },
			],
			"/b.jpg",
		],
		[
			"earliest added when positions tie",
			[
				{ id: "1", ...a, position: 0, createdAt: late },
				{ id: "2", ...b, position: 0, createdAt: early },
			],
			"/b.jpg",
		],
		[
			"lowest id when position and createdAt tie",
			[
				{ id: "3", ...a, position: 0, createdAt: early },
				{ id: "1", ...c, position: 0, createdAt: early },
				{ id: "2", ...b, position: 0, createdAt: early },
			],
			"/c.jpg",
		],
		[
			"show poster for an episode",
			[{ id: "1", showId: media("show"), position: 0, createdAt: early }],
			"/show.jpg",
		],
		[
			"no cover when the first item has no poster",
			[
				{ id: "1", movieId: media("none"), position: 0, createdAt: early },
				{ id: "2", ...a, position: 1, createdAt: early },
			],
			undefined,
		],
		["no cover for an empty List", [], undefined],
	])("cover: %s", async (name, items, cover) => {
		const slug = name.replaceAll(/\W+/g, "-");
		await createList(slug, items);

		const summary = (await service.getUserLists(did)).find(
			(list) => list.slug === slug,
		);
		expect(summary?.itemCount).toBe(items.length);
		expect(summary?.coverPosterPath).toBe(cover);

		const detail = await service.getList(did, slug, null, 1, 1);
		expect(detail?.items[0]?.media.posterPath ?? undefined).toBe(cover);
	});

	it("reads a fixed number of rows per List, not every item", async () => {
		await createList(
			"long",
			Array.from({ length: 50 }, (_, position) => ({
				id: String(position),
				position,
				createdAt: early,
			})),
		);
		rowsRead = 0;
		const lists = await service.getUserLists(did);
		expect(lists.find((list) => list.slug === "long")?.itemCount).toBe(50);
		expect(rowsRead).toBe(lists.length * 2);
	});

	it("leaves private and migrating Lists out of public summaries", async () => {
		await createList("private", [
			{ id: "1", ...a, position: 0, createdAt: early },
		]);
		await createList("migrating", [
			{ id: "1", ...b, position: 0, createdAt: early },
		]);
		await db.privacyScope.createMany({
			data: [
				{
					userDid: did,
					key: "lists:private",
					category: "lists",
					listRkey: "private",
					visibility: "private",
				},
				{
					userDid: did,
					key: "lists:migrating",
					category: "lists",
					listRkey: "migrating",
					visibility: "public",
					targetVisibility: "private",
				},
			],
		});
		const own = await service.getUserLists(did);
		const shown = await service.getPublicUserLists(did);
		expect(shown).toEqual(
			own.filter((list) => !["private", "migrating"].includes(list.slug)),
		);
		expect(own.length - shown.length).toBe(2);
	});
});
