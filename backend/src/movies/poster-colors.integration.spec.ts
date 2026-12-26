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
import { PosterColorsService } from "./poster-colors.service";

const url = process.env.CATALOGUE_TEST_DATABASE_URL;
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
	throw new Error("Catalogue tests require a disposable local database");

/** A palette from before palettes named their poster. */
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

	const prisma = db as unknown as PrismaService;
	let queue: PosterColorsService;
	let movies: MoviesService;
	let shows: ShowCatalogueService;

	/** Save a title and return as soon as the request would answer. */
	const save = (kind: "movie" | "show", poster: string | null) => {
		const title = {
			id,
			title: "Test",
			name: "Test",
			poster_path: poster,
		} as never;
		return kind === "movie"
			? movies.upsertMovie(title)
			: shows.upsertShow(title);
	};
	const read = (kind: "movie" | "show") =>
		kind === "movie"
			? movies.ensureMovieHasColors(String(id))
			: shows.ensureShowHasColors(String(id));
	const idle = () =>
		vi.waitFor(() => expect(queue).toMatchObject({ running: false }));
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
	const image = (poster: string) =>
		new Response(new Uint8Array(images.get(poster) as Buffer));
	/** Holds a poster's download open until the test answers it. */
	const hold = (poster: string) => {
		let answerWith = (_: Response) => {};
		const answer = new Promise<Response>((resolve) => {
			answerWith = resolve;
		});
		const requested = new Promise<void>((resolve) => {
			posters.set(poster, () => {
				resolve();
				return answer;
			});
		});
		return {
			requested,
			fail: () => answerWith(new Response("gone", { status: 404 })),
			finish: () => answerWith(image(poster)),
		};
	};
	const serve = (poster: string) =>
		posters.set(poster, async () => image(poster));

	beforeEach(async () => {
		id = randomInt(1_000_000_000, 2_000_000_000);
		queue = new PosterColorsService(prisma, extraction);
		movies = new MoviesService(prisma, queue, {} as never);
		shows = new ShowCatalogueService(prisma, queue, {} as never);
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

	describe.each(cases)("saving a $kind with $name", ({ kind, colors }) => {
		beforeEach(async () => {
			if (colors !== "new title")
				await seed(kind, "/earlier.jpg", colors ?? undefined);
		});

		it("answers while the poster is still downloading", async () => {
			const a = hold("/a.jpg");
			await save(kind, "/a.jpg");
			await a.requested;
			expect(await stored(kind)).toEqual({
				posterPath: "/a.jpg",
				colors: colors === "new title" ? null : colors,
			});
			a.finish();
			await idle();
			expect(await stored(kind)).toEqual({
				posterPath: "/a.jpg",
				colors: await paletteOf("/a.jpg"),
			});
		});

		it("does not give a new poster the palette of a slower earlier one", async () => {
			const a = hold("/a.jpg");
			const b = hold("/b.jpg");
			await save(kind, "/a.jpg");
			await a.requested;
			await save(kind, "/b.jpg");
			a.finish();
			await b.requested;
			expect(await stored(kind)).toEqual({
				posterPath: "/b.jpg",
				colors: colors === "new title" ? null : colors,
			});
			b.finish();
			await idle();
			expect((await stored(kind)).colors).toEqual(await paletteOf("/b.jpg"));
		});
	});

	describe.each(["movie", "show"] as const)("a %s", (kind) => {
		it("keeps its palette when the new poster fails, until it is read again", async () => {
			await seed(kind, "/a.jpg", OUTDATED);
			hold("/b.jpg").fail();
			await save(kind, "/b.jpg");
			await idle();
			expect(await stored(kind)).toEqual({
				posterPath: "/b.jpg",
				colors: OUTDATED,
			});

			serve("/b.jpg");
			expect(await read(kind)).toEqual(OUTDATED);
			await idle();
			expect((await stored(kind)).colors).toEqual(await paletteOf("/b.jpg"));
		});

		it.each([
			["no", undefined],
			["an old", OUTDATED],
		])(
			"with %s palette keeps one stored during the download",
			async (_, old) => {
				await seed(kind, "/a.jpg", old);
				const a = hold("/a.jpg");
				await save(kind, "/a.jpg");
				await a.requested;
				const backfilled = {
					...OUTDATED,
					primary: "#999999",
					poster: "/a.jpg",
				};
				const data = { colors: backfilled };
				if (kind === "movie")
					await db.movie.update({ where: { movieId: String(id) }, data });
				else await db.show.update({ where: { showId: String(id) }, data });
				a.finish();
				await idle();
				expect((await stored(kind)).colors).toEqual(backfilled);
			},
		);

		it("is read without waiting for missing colors", async () => {
			await seed(kind, "/a.jpg");
			const a = hold("/a.jpg");
			expect(await read(kind)).toBeNull();
			await a.requested;
			a.finish();
			await idle();
			expect(await read(kind)).toEqual(await paletteOf("/a.jpg"));
		});
	});
});
