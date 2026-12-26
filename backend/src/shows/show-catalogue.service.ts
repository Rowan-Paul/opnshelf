import { Injectable, Logger } from "@nestjs/common";
import { ColorExtractionService } from "../movies/color-extraction.service";
import { newPosterColors } from "../movies/poster-colors";
import { PrismaService } from "../prisma/prisma.service";
import { isBackground } from "../tmdb/tmdb-pacer";
import {
	ShowsTmdbService,
	type TMDBSeason,
	type TMDBShow,
} from "./shows-tmdb.service";
import { dbDateOf, dbNow, nowMs, yearOf } from "../common/time";

export type ShowColors = {
	primary?: string;
	secondary?: string;
	accent?: string;
	muted?: string;
};

type EpisodeRef = { seasonNumber: number; episodeNumber: number };

type SeasonCounts = {
	seasonNumber: number;
	episodeCount: number | null;
	_count: { episodes: number };
};

const STALE_MS = 24 * 60 * 60 * 1000;
/** How long a finished sync is trusted when TMDB's own counts disagree. */
const MISMATCH_HOLD_MS = 60 * 60 * 1000;
/** Shortest gap between syncs for the same Episode that TMDB does not list. */
const MISSING_EPISODE_RETRY_MS = 60 * 1000;
const MAX_MISMATCH_HOLDS = 2000;
const MAX_MISSING_EPISODES = 50;

type MismatchHold = {
	counts: string;
	syncedAt: number;
	/** Requested Episodes this sync did not find, as `season:episode`. */
	missing: Set<string>;
};

function isCatalogueComplete(seasons: SeasonCounts[]): boolean {
	return (
		seasons.length > 0 &&
		seasons.every(
			(season) =>
				season.episodeCount !== null &&
				season._count.episodes === season.episodeCount,
		)
	);
}

/** Any later change to a count, by a sync or the notification worker, differs. */
function countsKey(seasons: SeasonCounts[]): string {
	return seasons
		.map((s) => `${s.seasonNumber}:${s.episodeCount}/${s._count.episodes}`)
		.sort()
		.join();
}

/** Prisma counts a relation by grouping its whole table, here every Episode in
 * the catalogue, unless the count itself is filtered. */
function episodeCountOf(showId: string) {
	return { episodes: { where: { season: { showId } } } } as const;
}

/**
 * The persisted Show / Season / Episode catalogue: TMDB metadata indexed into
 * Postgres, plus the local reads that prefer that index over a TMDB round-trip.
 */
@Injectable()
export class ShowCatalogueService {
	private readonly logger = new Logger(ShowCatalogueService.name);
	/** By TMDB lane and Show. */
	private readonly runningSyncs = new Map<string, Promise<void>>();
	/**
	 * Shows whose counts still disagreed after a complete sync. Fetching again
	 * gives the same answer until TMDB is edited, so it waits. In process only: a
	 * restart costs one extra sync per Show.
	 */
	private readonly mismatchHolds = new Map<string, MismatchHold>();

	constructor(
		private prisma: PrismaService,
		private colorExtraction: ColorExtractionService,
		private showsTmdb: ShowsTmdbService,
	) {}

	async getShowByTMDBId(showId: string) {
		return this.prisma.show.findUnique({
			where: { showId },
		});
	}

	async upsertShow(showData: TMDBShow) {
		const showId = showData.id.toString();
		const posterPath = showData.poster_path ?? null;
		const stored = await this.prisma.show.findUnique({
			where: { showId },
			select: { colors: true },
		});
		const data = {
			title: showData.name,
			posterPath,
			backdropPath: showData.backdrop_path ?? null,
			firstAirYear: showData.first_air_date
				? yearOf(showData.first_air_date)
				: null,
			firstAirDate: showData.first_air_date
				? dbDateOf(showData.first_air_date)
				: null,
			overview: showData.overview ?? null,
			colors: await newPosterColors(
				this.colorExtraction,
				posterPath,
				stored?.colors,
			),
		};

		return this.prisma.show.upsert({
			where: { showId },
			create: { showId, ...data },
			update: data,
		});
	}

	/**
	 * Bring a Show's stored Seasons and Episodes up to date when they are
	 * incomplete or a day old. Pass the `episodes` being saved so one that is not
	 * stored yet is looked up. Concurrent callers in one TMDB lane share a sync:
	 * a visitor's save must not wait on background work, and its own sync takes
	 * over the reads they share.
	 */
	async syncShowMetadata(
		showId: string,
		options: { force?: boolean; episodes?: EpisodeRef[] } = {},
	): Promise<void> {
		if (!options.force && !(await this.needsSync(showId, options.episodes))) {
			return;
		}

		const key = `${isBackground() ? "background" : "visitor"}:${showId}`;
		let sync = this.runningSyncs.get(key);
		if (!sync) {
			sync = this.syncAndHold(showId, options.episodes).finally(() =>
				this.runningSyncs.delete(key),
			);
			this.runningSyncs.set(key, sync);
		}
		return sync;
	}

	private async needsSync(
		showId: string,
		episodes: EpisodeRef[] = [],
	): Promise<boolean> {
		const seasons = await this.getSeasonCounts(showId);
		if (isCatalogueComplete(seasons)) {
			const newest = Math.max(...seasons.map((s) => s.updatedAt.getTime()));
			return nowMs() - newest >= STALE_MS;
		}

		const hold = this.mismatchHolds.get(showId);
		if (!hold || hold.counts !== countsKey(seasons)) return true;
		const age = nowMs() - hold.syncedAt;
		if (age >= MISMATCH_HOLD_MS) return true;
		const missing = await this.findMissingEpisodes(showId, episodes);
		return age < MISSING_EPISODE_RETRY_MS
			? missing.some((episode) => !hold.missing.has(episode))
			: missing.length > 0;
	}

	/**
	 * The requested Episodes that are not stored, as `season:episode`. Specials
	 * (Season 0) are never stored, so they are no reason to sync.
	 */
	private async findMissingEpisodes(
		showId: string,
		episodes: EpisodeRef[],
	): Promise<string[]> {
		const wanted = episodes.filter((episode) => episode.seasonNumber > 0);
		if (wanted.length === 0) return [];
		const stored = await this.prisma.episode.findMany({
			where: {
				showId,
				seasonNumber: { in: [...new Set(wanted.map((e) => e.seasonNumber))] },
			},
			select: { seasonNumber: true, episodeNumber: true },
		});
		const known = new Set(
			stored.map((e) => `${e.seasonNumber}:${e.episodeNumber}`),
		);
		return wanted
			.map((e) => `${e.seasonNumber}:${e.episodeNumber}`)
			.filter((episode) => !known.has(episode));
	}

	private getSeasonCounts(showId: string) {
		return this.prisma.season.findMany({
			where: { showId, seasonNumber: { gt: 0 } },
			select: {
				seasonNumber: true,
				episodeCount: true,
				updatedAt: true,
				_count: { select: episodeCountOf(showId) },
			},
		});
	}

	/**
	 * Both lanes share the hold. A failed sync drops it, whichever lane set it: at
	 * worst that costs one more sync, never a missed retry.
	 */
	private async syncAndHold(
		showId: string,
		episodes: EpisodeRef[] = [],
	): Promise<void> {
		try {
			await this.syncFromTmdb(showId);
		} catch (error) {
			this.mismatchHolds.delete(showId);
			throw error;
		}

		const seasons = await this.getSeasonCounts(showId);
		const missing = await this.findMissingEpisodes(showId, episodes);
		// Read after the last await: the other lane may have added to it.
		const earlier = this.mismatchHolds.get(showId)?.missing ?? [];
		this.mismatchHolds.delete(showId);
		if (isCatalogueComplete(seasons)) return;
		if (this.mismatchHolds.size >= MAX_MISMATCH_HOLDS) {
			const oldest = this.mismatchHolds.keys().next().value;
			if (oldest !== undefined) this.mismatchHolds.delete(oldest);
		}
		this.mismatchHolds.set(showId, {
			counts: countsKey(seasons),
			syncedAt: nowMs(),
			missing: new Set(
				[...new Set([...earlier, ...missing])].slice(-MAX_MISSING_EPISODES),
			),
		});
	}

	private async syncFromTmdb(showId: string): Promise<void> {
		// Fresh reads: this copy is persisted and refreshed on its own interval,
		// so reading through the TMDB cache would make it up to twice as stale.
		const show = await this.showsTmdb.getShowDetails(showId, { fresh: true });
		const dbShowId = show.id.toString();
		await this.upsertShow(show);
		const tmdbSeasons = (show.seasons ?? []).filter(
			(s) => s.season_number !== 0,
		);
		const failedSeasonNumbers: number[] = [];

		for (const tmdbSeason of tmdbSeasons) {
			let seasonDetail: TMDBSeason;
			try {
				seasonDetail = await this.showsTmdb.getSeasonDetails(
					showId,
					tmdbSeason.season_number,
					{ fresh: true },
				);
			} catch {
				failedSeasonNumbers.push(tmdbSeason.season_number);
				this.logger.warn(
					`Failed to fetch season ${tmdbSeason.season_number} for show ${showId}`,
				);
				continue;
			}

			const season = await this.prisma.season.upsert({
				where: {
					showId_seasonNumber: {
						showId: dbShowId,
						seasonNumber: tmdbSeason.season_number,
					},
				},
				create: {
					tmdbId: tmdbSeason.id,
					showId: dbShowId,
					seasonNumber: tmdbSeason.season_number,
					name: tmdbSeason.name,
					posterPath: tmdbSeason.poster_path ?? null,
					airDate: tmdbSeason.air_date ? dbDateOf(tmdbSeason.air_date) : null,
					episodeCount: tmdbSeason.episode_count ?? null,
				},
				update: {
					tmdbId: tmdbSeason.id,
					name: tmdbSeason.name,
					posterPath: tmdbSeason.poster_path ?? null,
					airDate: tmdbSeason.air_date ? dbDateOf(tmdbSeason.air_date) : null,
					episodeCount: tmdbSeason.episode_count ?? null,
				},
			});

			const episodes = seasonDetail.episodes ?? [];
			if (!episodes.length) continue;
			const seasonNumber = tmdbSeason.season_number;
			const current = await this.prisma.episode.findMany({
				where: { showId: dbShowId, seasonNumber },
				select: {
					episodeNumber: true,
					tmdbId: true,
					name: true,
					airDate: true,
					overview: true,
					stillPath: true,
				},
			});
			const byNumber = new Map(current.map((row) => [row.episodeNumber, row]));
			const rows = episodes.map((ep) => ({
				seasonId: season.id,
				showId: dbShowId,
				seasonNumber,
				episodeNumber: ep.episode_number,
				tmdbId: ep.id,
				name: ep.name,
				airDate: ep.air_date ? dbDateOf(ep.air_date) : null,
				overview: ep.overview ?? null,
				stillPath: ep.still_path ?? null,
			}));
			const missing = rows.filter((row) => !byNumber.has(row.episodeNumber));
			const inserted = missing.length
				? await this.prisma.episode.createMany({
						data: missing,
						skipDuplicates: true,
					})
				: { count: 0 };
			for (const row of rows) {
				const {
					showId,
					seasonNumber,
					episodeNumber,
					seasonId: _seasonId,
					...metadata
				} = row;
				const old = byNumber.get(episodeNumber);
				// A concurrent refresh may have inserted a missing row. Fall back to
				// upserts on a short insert so unique conflicts cannot hide missing data.
				if (!old && inserted.count === missing.length) continue;
				if (
					old &&
					old.tmdbId === metadata.tmdbId &&
					old.name === metadata.name &&
					old.airDate?.getTime() === metadata.airDate?.getTime() &&
					old.overview === metadata.overview &&
					old.stillPath === metadata.stillPath
				)
					continue;
				await this.prisma.episode.upsert({
					where: {
						showId_seasonNumber_episodeNumber: {
							showId,
							seasonNumber,
							episodeNumber,
						},
					},
					create: row,
					update: metadata,
				});
			}
		}
		// A detail response is the catalogue lifecycle boundary. Returning it after
		// a failed season fetch would cache a misleading denominator on clients.
		if (failedSeasonNumbers.length > 0) {
			throw new Error(
				`Could not synchronize seasons ${failedSeasonNumbers.join(", ")} for show ${showId}`,
			);
		}
	}

	async getEpisodeContextLocal(
		showId: string,
		seasonNumber: number,
		episodeNumber: number,
	): Promise<{
		previous: { seasonNumber: number; episodeNumber: number } | null;
		next: { seasonNumber: number; episodeNumber: number } | null;
	}> {
		const hasLocalData = await this.prisma.episode.count({
			where: { showId },
		});
		if (hasLocalData === 0) {
			return this.showsTmdb.getEpisodeContext(
				showId,
				seasonNumber,
				episodeNumber,
			);
		}

		const [previous, next] = await Promise.all([
			this.prisma.episode.findFirst({
				where: {
					showId,
					seasonNumber: { not: 0 },
					OR: [
						{
							seasonNumber,
							episodeNumber: { lt: episodeNumber },
						},
						{ seasonNumber: { lt: seasonNumber, gt: 0 } },
					],
				},
				orderBy: [{ seasonNumber: "desc" }, { episodeNumber: "desc" }],
				select: { seasonNumber: true, episodeNumber: true },
			}),
			this.prisma.episode.findFirst({
				where: {
					showId,
					seasonNumber: { not: 0 },
					airDate: { not: null, lte: dbNow() },
					OR: [
						{
							seasonNumber,
							episodeNumber: { gt: episodeNumber },
						},
						{ seasonNumber: { gt: seasonNumber } },
					],
				},
				orderBy: [{ seasonNumber: "asc" }, { episodeNumber: "asc" }],
				select: { seasonNumber: true, episodeNumber: true },
			}),
		]);

		return { previous, next };
	}

	async getLocalSeasons(showId: string) {
		return this.prisma.season.findMany({
			where: { showId, seasonNumber: { not: 0 } },
			orderBy: { seasonNumber: "asc" },
			include: { _count: { select: episodeCountOf(showId) } },
		});
	}

	async getLocalEpisodes(showId: string, seasonNumber: number) {
		return this.prisma.episode.findMany({
			where: { showId, seasonNumber },
			orderBy: { episodeNumber: "asc" },
		});
	}

	async ensureShowHasColors(showId: string): Promise<ShowColors | null> {
		const show = await this.prisma.show.findUnique({
			where: { showId },
			select: {
				posterPath: true,
				colors: true,
			},
		});

		if (!show) {
			return null;
		}

		const existingColors = show.colors as ShowColors | null;
		if (existingColors?.primary) {
			return existingColors;
		}

		const colors = await this.colorExtraction.extractColorsFromPoster(
			show.posterPath,
		);
		if (!colors) {
			return existingColors ?? null;
		}

		await this.prisma.show.update({
			where: { showId },
			data: { colors },
		});

		return colors;
	}
}
