import { resolvePosterColors } from "./poster-colors";

const OLD = {
	primary: "#111111",
	secondary: "#222222",
	accent: "#333333",
	muted: "#444444",
};
const NEW = {
	primary: "#AAAAAA",
	secondary: "#bbbbbb",
	accent: "#cccccc",
	muted: "#dddddd",
};

describe("resolvePosterColors", () => {
	const extraction = { extractColorsFromPoster: vi.fn() };

	beforeEach(() => {
		extraction.extractColorsFromPoster.mockReset().mockResolvedValue(NEW);
	});

	it("reuses the stored palette of an unchanged poster without a download", async () => {
		await expect(
			resolvePosterColors(extraction, "/a.jpg", {
				posterPath: "/a.jpg",
				colors: OLD,
			}),
		).resolves.toEqual(OLD);
		expect(extraction.extractColorsFromPoster).not.toHaveBeenCalled();
	});

	it.each([
		["a new title", null],
		["a changed poster", { posterPath: "/old.jpg", colors: OLD }],
		["a first poster", { posterPath: null, colors: OLD }],
		["no stored palette", { posterPath: "/a.jpg", colors: null }],
		["a non-object palette", { posterPath: "/a.jpg", colors: "#111111" }],
		["an empty palette", { posterPath: "/a.jpg", colors: {} }],
		[
			"a palette missing a color",
			{ posterPath: "/a.jpg", colors: { ...OLD, muted: undefined } },
		],
		[
			"a palette with a malformed color",
			{ posterPath: "/a.jpg", colors: { ...OLD, accent: "red" } },
		],
	])("extracts for %s", async (_case, stored) => {
		await expect(
			resolvePosterColors(extraction, "/a.jpg", stored),
		).resolves.toEqual(NEW);
		expect(extraction.extractColorsFromPoster).toHaveBeenCalledWith("/a.jpg");
	});

	it("leaves the stored palette alone when the title has no poster", async () => {
		await expect(
			resolvePosterColors(extraction, null, { posterPath: null, colors: OLD }),
		).resolves.toBeUndefined();
		expect(extraction.extractColorsFromPoster).not.toHaveBeenCalled();
	});

	it("leaves a missing palette alone when the download fails", async () => {
		extraction.extractColorsFromPoster.mockResolvedValue(null);
		await expect(
			resolvePosterColors(extraction, "/a.jpg", {
				posterPath: "/a.jpg",
				colors: null,
			}),
		).resolves.toBeUndefined();
	});

	it("keeps the previous palette after a failed download and retries on the next write", async () => {
		extraction.extractColorsFromPoster.mockResolvedValueOnce(null);
		const kept = await resolvePosterColors(extraction, "/new.jpg", {
			posterPath: "/old.jpg",
			colors: OLD,
		});
		expect(kept).toMatchObject(OLD);

		await expect(
			resolvePosterColors(extraction, "/new.jpg", {
				posterPath: "/new.jpg",
				colors: kept,
			}),
		).resolves.toEqual(NEW);
	});
});
