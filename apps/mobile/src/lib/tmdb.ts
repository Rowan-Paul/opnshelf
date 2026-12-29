import { formatCatalogueDate } from "@opnshelf/api";

/**
 * TMDB image URL helpers. The API returns bare `*_path` fragments
 * (e.g. `/abc.jpg`); these resolve them to fully-qualified CDN URLs at the
 * sizes the mobile UI needs. Returns `undefined` when the path is missing so
 * callers can render a placeholder.
 */
const IMAGE_BASE = "https://image.tmdb.org/t/p";

/**
 * TMDB sends WebP only to clients that name it, and the native image libraries
 * do not. The same picture is about a third smaller than the JPEG.
 */
const WEBP_HEADERS = { Accept: "image/webp,image/*;q=0.8" };

/** Image source for a TMDB URL. Other URLs keep their default headers. */
export function tmdbImageSource(url: string | undefined): {
	uri?: string;
	headers?: Record<string, string>;
} {
	return url?.startsWith(`${IMAGE_BASE}/`)
		? { uri: url, headers: WEBP_HEADERS }
		: { uri: url };
}

export function posterUrl(
	path: string | null | undefined,
	size: "w185" | "w342" | "w500" = "w342",
): string | undefined {
	return path ? `${IMAGE_BASE}/${size}${path}` : undefined;
}

export function backdropUrl(
	path: string | null | undefined,
	size: "w780" | "w1280" = "w780",
): string | undefined {
	return path ? `${IMAGE_BASE}/${size}${path}` : undefined;
}

export function profileUrl(
	path: string | null | undefined,
	size: "w185" | "h632" = "w185",
): string | undefined {
	return path ? `${IMAGE_BASE}/${size}${path}` : undefined;
}

export function stillUrl(
	path: string | null | undefined,
	size: "w300" | "w780" = "w300",
): string | undefined {
	return path ? `${IMAGE_BASE}/${size}${path}` : undefined;
}

/** Extract a 4-digit year from a TMDB date string (YYYY-MM-DD). */
export function yearFromDate(
	date: string | null | undefined,
): string | undefined {
	if (!date) return undefined;
	const year = date.slice(0, 4);
	return /^\d{4}$/.test(year) ? year : undefined;
}

/** Format an ISO date as a long, readable date (`12 June 2026`). */
export function formatLongDate(
	date: string | null | undefined,
): string | undefined {
	return formatCatalogueDate(date);
}
