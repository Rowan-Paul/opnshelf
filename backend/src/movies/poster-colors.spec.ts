import { newPosterColors } from "./poster-colors";

const OLD = {
	primary: "#111111",
	secondary: "#222222",
	accent: "#333333",
	muted: "#444444",
	poster: "/a.jpg",
};
const NEW = { ...OLD, primary: "#AAAAAA" };

describe("newPosterColors", () => {
	const extraction = { extractColorsFromPoster: vi.fn() };

	beforeEach(() => {
		extraction.extractColorsFromPoster.mockReset().mockResolvedValue(NEW);
	});

	it.each([
		["the stored palette was made from this poster", "/a.jpg", OLD],
		["the title has no poster", null, OLD],
	])(
		"leaves the palette alone without a download when %s",
		async (_case, poster, stored) => {
			await expect(
				newPosterColors(extraction, poster, stored),
			).resolves.toBeUndefined();
			expect(extraction.extractColorsFromPoster).not.toHaveBeenCalled();
		},
	);

	it.each([
		["a new title", undefined],
		["no stored palette", null],
		["a palette of another poster", { ...OLD, poster: "/old.jpg" }],
		["a palette without a poster", { ...OLD, poster: undefined }],
		["a non-object palette", "#111111"],
		["a palette with only a poster", { poster: "/a.jpg" }],
		["a palette missing a color", { ...OLD, muted: undefined }],
		["a palette with a malformed color", { ...OLD, accent: "red" }],
	])("extracts for %s", async (_case, stored) => {
		await expect(
			newPosterColors(extraction, "/a.jpg", stored),
		).resolves.toEqual(NEW);
		expect(extraction.extractColorsFromPoster).toHaveBeenCalledWith("/a.jpg");
	});

	it("leaves the stored palette alone when the poster cannot be read", async () => {
		extraction.extractColorsFromPoster.mockResolvedValue(null);
		await expect(
			newPosterColors(extraction, "/new.jpg", OLD),
		).resolves.toBeUndefined();
	});
});
