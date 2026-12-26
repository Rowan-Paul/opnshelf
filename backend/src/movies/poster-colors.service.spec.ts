import { Logger } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { ColorExtractionService } from "./color-extraction.service";
import { PosterColorsService } from "./poster-colors.service";

const OLD = {
	primary: "#111111",
	secondary: "#222222",
	accent: "#333333",
	muted: "#444444",
	poster: "/a.jpg",
};
const NEW = { ...OLD, primary: "#AAAAAA" };

describe("PosterColorsService", () => {
	const extractColorsFromPoster = vi.fn();
	const model = () => ({ findUnique: vi.fn(), updateMany: vi.fn() });
	const movie = model();
	const show = model();
	let service: PosterColorsService;
	const settle = () => new Promise((resolve) => setImmediate(resolve));

	beforeEach(() => {
		vi.resetAllMocks();
		extractColorsFromPoster.mockResolvedValue(NEW);
		movie.findUnique.mockResolvedValue({ posterPath: "/a.jpg", colors: null });
		service = new PosterColorsService(
			{ movie, show } as unknown as PrismaService,
			{ extractColorsFromPoster } as unknown as ColorExtractionService,
		);
	});
	afterEach(() => vi.restoreAllMocks());

	it.each([
		["the stored palette was made from this poster", "/a.jpg", OLD],
		["the title has no poster", null, null],
	])("does nothing when %s", async (_case, poster, stored) => {
		service.refresh("movie", "1", poster, stored);
		await settle();
		expect(movie.findUnique).not.toHaveBeenCalled();
		expect(extractColorsFromPoster).not.toHaveBeenCalled();
	});

	it.each([
		["a new title", undefined],
		["no stored palette", null],
		["a palette of another poster", { ...OLD, poster: "/old.jpg" }],
		["a palette without a poster", { ...OLD, poster: undefined }],
		["a non-object palette", "#111111"],
		["a palette with only a poster", { poster: "/a.jpg" }],
		["a palette missing a color", { ...OLD, muted: undefined }],
		["a palette with a malformed color", { ...OLD, accent: "red" }],
	])("reads the poster for %s", async (_case, stored) => {
		movie.findUnique.mockResolvedValue({
			posterPath: "/a.jpg",
			colors: stored,
		});
		service.refresh("movie", "1", "/a.jpg", stored);
		await settle();
		expect(movie.updateMany).toHaveBeenCalledWith({
			where: expect.objectContaining({ movieId: "1", posterPath: "/a.jpg" }),
			data: { colors: NEW },
		});
	});

	it("reads one poster at a time and a title saved again meanwhile only once", async () => {
		let finish = (_: unknown) => {};
		extractColorsFromPoster.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		show.findUnique.mockResolvedValue({ posterPath: "/s.jpg", colors: null });
		service.refresh("movie", "1", "/a.jpg", null);
		await settle();
		service.refresh("movie", "1", "/a.jpg", null);
		service.refresh("show", "1", "/s.jpg", null);
		await settle();
		expect(extractColorsFromPoster.mock.calls).toEqual([["/a.jpg"]]);

		movie.findUnique.mockResolvedValue({ posterPath: "/a.jpg", colors: NEW });
		finish(NEW);
		await settle();
		expect(extractColorsFromPoster.mock.calls).toEqual([
			["/a.jpg"],
			["/s.jpg"],
		]);
	});

	it("carries on after a poster or a write that fails", async () => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockReturnValue(undefined);
		extractColorsFromPoster.mockResolvedValueOnce(null);
		movie.updateMany.mockRejectedValueOnce(new Error("database went away"));
		for (const id of ["1", "2", "3"])
			service.refresh("movie", id, "/a.jpg", null);
		await settle();
		expect(
			movie.updateMany.mock.calls.map(([args]) => args.where.movieId),
		).toEqual(["2", "3"]);
		expect(warn).toHaveBeenCalledTimes(1);

		service.refresh("movie", "4", "/a.jpg", null);
		await settle();
		expect(movie.updateMany).toHaveBeenCalledTimes(3);
	});
});
