import { randomInt } from "node:crypto";
import { Logger } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { Jimp } from "jimp";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { type Prisma, PrismaClient } from "../generated/client";
import type { PrismaService } from "../prisma/prisma.service";
import { ShowCatalogueService } from "../shows/show-catalogue.service";
import { ColorExtractionService } from "./color-extraction.service";
import { MoviesService } from "./movies.service";

const { backfillCatalogueColors } =
	require("../../../scripts/backfill-catalogue-colors.cjs") as {
		backfillCatalogueColors: (
			prisma: unknown,
			extraction: unknown,
			nullFilter: unknown,
			all: boolean,
		) => Promise<{ updated: number; failed: number }>;
	};

const url = process.env.CATALOGUE_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Catalogue tests require a disposable local database");

/** What the backfill treats as an algorithm change: a palette with other values. */
const OUTDATED = {
	primary: "#111111",
	secondary: "#222222",
	accent: "#333333",
	muted: "#444444",
};

describe.skipIf(!url)("Poster palettes in PostgreSQL", () => {
	const db = new PrismaClient({
		adapter: new PrismaPg({ connectionString: url }),
	});
	const extraction = new ColorExtractionService();
	const posters = new Map<string, () => Promise<Response>>();
	const images = new Map<string, Buffer>();
	let id: number;

	const service = (prisma: unknown = db) => ({
		movie: new MoviesService(prisma as PrismaService, extraction, {} as never),
		show: new ShowCatalogueService(
			prisma as PrismaService,
			extraction,
			{} as never,
		),
	});
	const save = (
		kind: "movie" | "show",
		poster: string | null,
		prisma?: unknown,
	) => {
		const title = {
			id,
			title: "Test",
			name: "Test",
			poster_path: poster,
		} as never;
		return kind === "movie"
			? service(prisma).movie.upsertMovie(title)
			: service(prisma).show.upsertShow(title);
	};
	const stored = async (kind: "movie" | "show") => {
		const row =
			kind === "movie"
				? await db.movie.findUniqueOrThrow({ where: { movieId: String(id) } })
				: await db.show.findUniqueOrThrow({ where: { showId: String(id) } });
		return { posterPath: row.posterPath, colors: row.colors as unknown };
	};
	const seed = (
		kind: "movie" | "show",
		posterPath: string,
		colors?: Prisma.InputJsonValue,
	) =>
		kind === "movie"
			? db.movie.create({
					data: { movieId: String(id), title: "Test", posterPath, colors },
				})
			: db.show.create({
					data: { showId: String(id), title: "Test", posterPath, colors },
				});
	const paletteOf = async (poster: string) =>
		expect.objectContaining({
			...(await extraction.extractColorsFromPoster(poster)),
		});
	/** Holds a poster's download open until the test answers it. */
	const hold = (poster: string) => {
		let fail = () => {};
		const answer = new Promise<Response>((resolve) => {
			fail = () => resolve(new Response("gone", { status: 404 }));
		});
		const requested = new Promise<void>((resolve) => {
			posters.set(poster, () => {
				resolve();
				return answer;
			});
		});
		return { requested, fail };
	};
	const serve = (poster: string) =>
		posters.set(
			poster,
			async () => new Response(new Uint8Array(images.get(poster) as Buffer)),
		);

	beforeEach(async () => {
		id = randomInt(1_000_000_000, 2_000_000_000);
		for (const [poster, color] of [
			["/a.jpg", 0xc04040ff],
			["/b.jpg", 0x40c040ff],
		] as const) {
			images.set(
				poster,
				await new Jimp({ width: 30, height: 45, color }).getBuffer("image/png"),
			);
			serve(poster);
		}
		vi.stubGlobal("fetch", (input: string) => {
			const poster = `/${String(input).split("/").pop()}`;
			return (posters.get(poster) as () => Promise<Response>)();
		});
		vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
	});
	afterEach(async () => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		await db.movie.deleteMany({ where: { movieId: String(id) } });
		await db.show.deleteMany({ where: { showId: String(id) } });
	});
	afterAll(() => db.$disconnect());

	const starts: [string, Prisma.InputJsonValue | null | "new title"][] = [
		["a new title", "new title"],
		["missing colors", null],
		["malformed colors", { primary: "red" }],
		["an outdated palette of an earlier poster", OUTDATED],
	];
	const cases = (["movie", "show"] as const).flatMap((kind) =>
		starts.map(([name, colors]) => ({ kind, name, colors })),
	);

	describe.each(cases)(
		"two saves of a $kind with $name",
		({ kind, colors }) => {
			beforeEach(async () => {
				if (colors !== "new title")
					await seed(kind, "/earlier.jpg", colors ?? undefined);
			});

			it("repairs the palette when the failed save finishes last", async () => {
				const a = hold("/a.jpg");
				const failing = save(kind, "/a.jpg");
				await a.requested;
				await save(kind, "/b.jpg");
				a.fail();
				await failing;
				expect((await stored(kind)).posterPath).toBe("/a.jpg");

				serve("/a.jpg");
				await save(kind, "/a.jpg");
				expect(await stored(kind)).toEqual({
					posterPath: "/a.jpg",
					colors: await paletteOf("/a.jpg"),
				});
			});

			it("keeps the new palette when the failed save finishes first", async () => {
				const a = hold("/a.jpg");
				const failing = save(kind, "/a.jpg");
				await a.requested;
				a.fail();
				await failing;
				await save(kind, "/b.jpg");
				expect(await stored(kind)).toEqual({
					posterPath: "/b.jpg",
					colors: await paletteOf("/b.jpg"),
				});
			});
		},
	);

	describe.each(["movie", "show"] as const)("a %s", (kind) => {
		it("never treats a palette from before the poster key as the new poster's", async () => {
			await seed(kind, "/a.jpg", OUTDATED);
			hold("/b.jpg").fail();
			await save(kind, "/b.jpg");
			expect(await stored(kind)).toEqual({
				posterPath: "/b.jpg",
				colors: OUTDATED,
			});

			serve("/b.jpg");
			await save(kind, "/b.jpg");
			expect((await stored(kind)).colors).toEqual(await paletteOf("/b.jpg"));
		});

		it("follows a poster that changes and changes back", async () => {
			await save(kind, "/a.jpg");
			hold("/b.jpg").fail();
			await save(kind, "/b.jpg");
			await save(kind, "/a.jpg");
			expect(await stored(kind)).toEqual({
				posterPath: "/a.jpg",
				colors: await paletteOf("/a.jpg"),
			});

			serve("/b.jpg");
			await save(kind, "/b.jpg");
			expect(await stored(kind)).toEqual({
				posterPath: "/b.jpg",
				colors: await paletteOf("/b.jpg"),
			});
		});

		it("does not undo a backfill that runs during a save", async () => {
			await save(kind, "/a.jpg");
			const current = await stored(kind);
			const old = { ...(current.colors as object), ...OUTDATED };
			if (kind === "movie")
				await db.movie.update({
					where: { movieId: String(id) },
					data: { colors: old },
				});
			else
				await db.show.update({
					where: { showId: String(id) },
					data: { colors: old },
				});

			// The backfill commits between this save's read and its write.
			const model = { findMany: async () => [] };
			let backfilled = false;
			const own = {
				findMany: async ({ where }: { where: Record<string, unknown> }) =>
					where[`${kind}Id`]
						? []
						: [
								{
									[`${kind}Id`]: String(id),
									posterPath: "/a.jpg",
									colors: old,
								},
							],
				updateMany: (args: never) =>
					kind === "movie"
						? db.movie.updateMany(args)
						: db.show.updateMany(args),
			};
			const read = async ({ args, query }: { args: never; query: never }) => {
				const row = await (query as (a: never) => Promise<unknown>)(args);
				if (!backfilled) {
					backfilled = true;
					const totals = await backfillCatalogueColors(
						{ movie: model, show: model, [kind]: own },
						extraction,
						null,
						true,
					);
					expect(totals).toEqual({ updated: 1, failed: 0 });
				}
				return row;
			};
			const racing = db.$extends({
				query: { [kind]: { findUnique: read } },
			} as never);
			await save(kind, "/a.jpg", racing);

			expect(backfilled).toBe(true);
			expect(await stored(kind)).toEqual({
				posterPath: "/a.jpg",
				colors: await paletteOf("/a.jpg"),
			});
		});
	});
});
