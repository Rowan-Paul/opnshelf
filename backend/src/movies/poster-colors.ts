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

/**
 * The palette to store with `posterPath`, or `undefined` to leave the stored
 * one alone, including when the poster cannot be read. A stored palette counts
 * only when it names this poster as its source: the row's posterPath can change
 * without it. Palettes from before that key are extracted once more.
 *
 * A palette made by an older extraction algorithm still counts;
 * docs/runbooks/catalogue-color-backfill.md recalculates those.
 */
export async function newPosterColors(
	extraction: Pick<ColorExtractionService, "extractColorsFromPoster">,
	posterPath: string | null,
	stored: unknown,
): Promise<ColorPalette | undefined> {
	if (!posterPath) return undefined;
	if (isPalette(stored) && stored.poster === posterPath) return undefined;
	return (await extraction.extractColorsFromPoster(posterPath)) ?? undefined;
}
