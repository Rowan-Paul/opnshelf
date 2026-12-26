import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import {
	ColorExtractionService,
	type ColorPalette,
} from "./color-extraction.service";

const PALETTE_KEYS = ["primary", "secondary", "accent", "muted"] as const;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

type Title = { kind: "movie" | "show"; id: string };

function isPalette(colors: unknown): colors is ColorPalette {
	if (typeof colors !== "object" || colors === null) return false;
	const palette = colors as Record<string, unknown>;
	return PALETTE_KEYS.every((key) => {
		const color = palette[key];
		return typeof color === "string" && HEX_COLOR.test(color);
	});
}

/**
 * True when the stored palette was made from this poster, or there is no poster
 * to read. The row's posterPath can change without its palette, so the palette
 * names its source. Palettes from before that key are extracted once more.
 *
 * A palette made by an older extraction algorithm still counts;
 * docs/runbooks/catalogue-color-backfill.md recalculates those.
 */
function isCurrent(posterPath: string | null, stored: unknown): boolean {
	return !posterPath || (isPalette(stored) && stored.poster === posterPath);
}

/**
 * Reads poster palettes in the background, one title at a time, so no request
 * waits for the image server. The queue lives in memory: a title lost to a
 * restart or a failed download is queued again by its next save.
 */
@Injectable()
export class PosterColorsService {
	private readonly logger = new Logger(PosterColorsService.name);
	private readonly waiting = new Map<string, Title>();
	private running = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly extraction: ColorExtractionService,
	) {}

	/** Queue a saved title unless its stored palette belongs to this poster. */
	refresh(
		kind: Title["kind"],
		id: string,
		posterPath: string | null,
		stored: unknown,
	): void {
		if (isCurrent(posterPath, stored)) return;
		this.waiting.set(`${kind}:${id}`, { kind, id });
		if (!this.running) void this.run();
	}

	private async run(): Promise<void> {
		this.running = true;
		// Titles queued during the loop are visited too.
		for (const [key, title] of this.waiting) {
			this.waiting.delete(key);
			try {
				await this.update(title);
			} catch (error) {
				this.logger.warn(
					`Failed to store colors of ${key}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		this.running = false;
	}

	private async update({ kind, id }: Title): Promise<void> {
		const select = { posterPath: true, colors: true } as const;
		const row =
			kind === "movie"
				? await this.prisma.movie.findUnique({ where: { movieId: id }, select })
				: await this.prisma.show.findUnique({ where: { showId: id }, select });
		if (!row || isCurrent(row.posterPath, row.colors)) return;
		const { posterPath } = row;
		const colors = await this.extraction.extractColorsFromPoster(posterPath);
		if (!colors) return;
		// A save that changed the poster meanwhile has queued this title again, and
		// a palette the backfill stored meanwhile may come from a newer algorithm.
		const unchanged = {
			posterPath,
			colors: {
				equals: (row.colors ?? Prisma.AnyNull) as Prisma.InputJsonValue,
			},
		};
		if (kind === "movie")
			await this.prisma.movie.updateMany({
				where: { movieId: id, ...unchanged },
				data: { colors },
			});
		else
			await this.prisma.show.updateMany({
				where: { showId: id, ...unchanged },
				data: { colors },
			});
	}
}
