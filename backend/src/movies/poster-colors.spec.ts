import type { ColorPalette } from "./color-extraction.service";
import { saveWithPosterColors } from "./poster-colors";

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

type Stored = { posterPath: string | null; colors: unknown };

/** One in-memory catalogue row with the semantics the Prisma callers provide. */
function rowWith(posterPath: string | null, initial: Stored | null) {
	const state = { stored: initial };
	const write = (colors: ColorPalette | undefined) => {
		state.stored = {
			posterPath,
			colors: colors ?? state.stored?.colors ?? null,
		};
		return state.stored;
	};
	return {
		state,
		read: vi.fn(async () => state.stored),
		upsert: vi.fn(async (colors: ColorPalette | undefined) => write(colors)),
		updateIf: vi.fn(
			async (
				match: { posterPath: string | null; colors: { equals: ColorPalette } },
				colors: ColorPalette,
			) =>
				state.stored?.posterPath === match.posterPath &&
				JSON.stringify(state.stored.colors) ===
					JSON.stringify(match.colors.equals)
					? [write(colors)]
					: [],
		),
	};
}

describe("saveWithPosterColors", () => {
	const extraction = { extractColorsFromPoster: vi.fn() };

	beforeEach(() => {
		extraction.extractColorsFromPoster.mockReset().mockResolvedValue(NEW);
	});

	it("reuses the stored palette of an unchanged poster without a download", async () => {
		const row = rowWith("/a.jpg", { posterPath: "/a.jpg", colors: OLD });
		await saveWithPosterColors(extraction, "/a.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/a.jpg", colors: OLD });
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
		const row = rowWith("/a.jpg", stored);
		await saveWithPosterColors(extraction, "/a.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/a.jpg", colors: NEW });
		expect(extraction.extractColorsFromPoster).toHaveBeenCalledWith("/a.jpg");
	});

	it("leaves the stored palette alone when the title has no poster", async () => {
		const row = rowWith(null, { posterPath: "/a.jpg", colors: OLD });
		await saveWithPosterColors(extraction, null, row);
		expect(row.state.stored).toEqual({ posterPath: null, colors: OLD });
		expect(extraction.extractColorsFromPoster).not.toHaveBeenCalled();
	});

	it("saves without a palette when the first download fails", async () => {
		extraction.extractColorsFromPoster.mockResolvedValue(null);
		const row = rowWith("/a.jpg", null);
		await saveWithPosterColors(extraction, "/a.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/a.jpg", colors: null });
	});

	it("keeps the previous palette after a failed download and retries on the next write", async () => {
		extraction.extractColorsFromPoster.mockResolvedValueOnce(null);
		const row = rowWith("/new.jpg", { posterPath: "/old.jpg", colors: OLD });
		await saveWithPosterColors(extraction, "/new.jpg", row);
		expect(row.state.stored).toMatchObject({
			posterPath: "/new.jpg",
			colors: OLD,
		});

		await saveWithPosterColors(extraction, "/new.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/new.jpg", colors: NEW });
	});

	it("does not overwrite a palette another save stored during a failed download", async () => {
		const row = rowWith("/new.jpg", { posterPath: "/old.jpg", colors: OLD });
		extraction.extractColorsFromPoster.mockImplementation(async () => {
			row.state.stored = { posterPath: "/new.jpg", colors: NEW };
			return null;
		});
		await saveWithPosterColors(extraction, "/new.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/new.jpg", colors: NEW });
		expect(extraction.extractColorsFromPoster).toHaveBeenCalledTimes(1);
	});

	it("does not undo a backfill that recalculated the palette after the read", async () => {
		const row = rowWith("/a.jpg", { posterPath: "/a.jpg", colors: OLD });
		row.read.mockImplementationOnce(async () => {
			const before = row.state.stored;
			row.state.stored = { posterPath: "/a.jpg", colors: NEW };
			return before;
		});
		await saveWithPosterColors(extraction, "/a.jpg", row);
		expect(row.state.stored).toEqual({ posterPath: "/a.jpg", colors: NEW });
	});
});
