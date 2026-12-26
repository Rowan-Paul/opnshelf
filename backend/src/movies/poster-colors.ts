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
 * one alone. The poster is downloaded only when the stored palette does not
 * belong to it. A palette made by an older extraction algorithm still counts
 * as belonging: docs/runbooks/catalogue-color-backfill.md recalculates those.
 */
export async function resolvePosterColors(
	extraction: Pick<ColorExtractionService, "extractColorsFromPoster">,
	posterPath: string | null,
	stored: { posterPath: string | null; colors: unknown } | null,
): Promise<ColorPalette | undefined> {
	if (!posterPath) return undefined;

	const palette = isPalette(stored?.colors) ? stored.colors : undefined;
	const samePoster = stored?.posterPath === posterPath;
	if (palette && samePoster && !palette.stale) {
		// Returned rather than skipped, so that a concurrent write for another
		// poster cannot leave its palette next to this path.
		return palette;
	}

	const extracted = await extraction.extractColorsFromPoster(posterPath);
	if (extracted) return extracted;

	// The previous poster's palette stays on screen, marked so that the next
	// write tries again even though the stored path will match by then.
	return palette && !samePoster ? { ...palette, stale: "true" } : undefined;
}
