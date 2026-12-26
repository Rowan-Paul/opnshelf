import type {
	ColorExtractionService,
	ColorPalette,
} from "./color-extraction.service";

const PALETTE_KEYS = ["primary", "secondary", "accent", "muted"] as const;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function isPalette(colors: unknown): colors is ColorPalette {
	if (typeof colors !== "object" || colors === null) return false;
	const palette = colors as Record<string, unknown>;
	return PALETTE_KEYS.every((key) => {
		const color = palette[key];
		return typeof color === "string" && HEX_COLOR.test(color);
	});
}

interface StoredPoster {
	posterPath: string | null;
	colors: unknown;
}

/** The catalogue row being saved; `colors: undefined` leaves the palette alone. */
interface CatalogueRow<Row> {
	read(): Promise<StoredPoster | null>;
	upsert(colors: ColorPalette | undefined): Promise<Row>;
	/** Updates only while the row still matches; returns the updated rows. */
	updateIf(
		match: { posterPath: string | null; colors: { equals: ColorPalette } },
		colors: ColorPalette,
	): Promise<Row[]>;
}

const MAX_ATTEMPTS = 3;

/**
 * Saves a catalogue row with the palette of `posterPath`. The poster is
 * downloaded only when the stored palette does not belong to it. A palette made
 * by an older extraction algorithm still counts as belonging:
 * docs/runbooks/catalogue-color-backfill.md recalculates those.
 */
export async function saveWithPosterColors<Row>(
	extraction: Pick<ColorExtractionService, "extractColorsFromPoster">,
	posterPath: string | null,
	row: CatalogueRow<Row>,
): Promise<Row> {
	if (!posterPath) return row.upsert(undefined);

	let downloadFailed = false;
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const stored = await row.read();
		const palette = isPalette(stored?.colors) ? stored.colors : undefined;
		const samePoster = stored?.posterPath === posterPath;
		let keep = palette;

		if (!palette || !samePoster || palette.stale) {
			if (!downloadFailed) {
				const extracted = await extraction.extractColorsFromPoster(posterPath);
				if (extracted) return row.upsert(extracted);
				downloadFailed = true;
			}
			if (!palette || samePoster) return row.upsert(undefined);
			// The previous poster's palette stays on screen, marked so that the
			// next write tries again even though the stored path will match.
			keep = { ...palette, stale: "true" };
		}

		// Another save or the backfill may have stored a newer palette since the
		// read. Keeping this one must not overwrite it, so then look again.
		if (stored && palette && keep) {
			const [saved] = await row.updateIf(
				{ posterPath: stored.posterPath, colors: { equals: palette } },
				keep,
			);
			if (saved) return saved;
		}
	}
	return row.upsert(undefined);
}
