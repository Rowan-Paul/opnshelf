import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { MoviesTmdbService } from "../movies/movies-tmdb.service";
import { ShowsTmdbService, type TMDBShow } from "../shows/shows-tmdb.service";
import { ShowProgressService } from "../shows/show-progress.service";
import type {
	WatchPickerItemDto,
	WatchPickerQueryDto,
} from "./watch-picker.dto";
import { nowMs, utcToday } from "../common/time";

type EpisodePosition = { seasonNumber: number; episodeNumber: number };
type Candidate = { mediaType: "movie" | "show"; mediaId: string };
type PickerContext = {
	country: string;
	serviceIds: number[];
	budget: number;
	today: string;
	watchedShows: Set<string>;
	watchedEpisodes: Set<string>;
	next: Map<string, EpisodePosition>;
	/** Aborts when nobody waits for the answer, or the scan ended or ran out of time. */
	stop: AbortSignal;
};

/** Titles read from TMDB at the same time. */
const SCAN_BATCH = 6;
/**
 * Matches that make a full answer. A client offers one at a time and says
 * every match was tried once they run out, so this is more than people skip.
 */
export const ENOUGH_MATCHES = 15;
/** With enough matches the scan still goes on this long: cached titles are nearly free. */
export const QUICK_SCAN_MS = 1_000;
/** Longest wait for an answer when matches are rare or TMDB is slow. */
export const MAX_SCAN_MS = 10_000;

/** A copy in random order, every order equally likely. */
function shuffled<T>(values: T[]): T[] {
	const result = [...values];
	for (let i = result.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[result[i], result[j]] = [result[j], result[i]];
	}
	return result;
}
export function watchingBudget(minutes: number) {
	return Math.floor(minutes - Math.min(minutes * 0.1, 15));
}
const episodeKey = (showId: string, season: number, episode: number) =>
	`${showId}:${season}:${episode}`;

/** Resolves when `signal` aborts. */
const aborted = (signal: AbortSignal): Promise<void> =>
	new Promise((resolve) => {
		if (signal.aborted) resolve();
		else signal.addEventListener("abort", () => resolve(), { once: true });
	});

@Injectable()
export class WatchPickerService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly movies: MoviesTmdbService,
		private readonly shows: ShowsTmdbService,
		private readonly progress: ShowProgressService,
	) {}
	/**
	 * `disconnected` aborts when the client is gone: no new TMDB reads start.
	 * Those under way finish into the cache, as other callers may share them.
	 */
	async get(
		userDid: string,
		query: WatchPickerQueryDto,
		disconnected: AbortSignal = new AbortController().signal,
	) {
		const [user, list, watches] = await Promise.all([
			this.prisma.user.findUniqueOrThrow({
				where: { did: userDid },
				select: { watchCountry: true },
			}),
			this.prisma.list.findFirst({
				where: { userDid, slug: "watchlist" },
				include: { items: true },
			}),
			this.prisma.trackedEpisode.findMany({
				where: { userDid, seasonNumber: { not: 0 } },
				select: { showId: true, seasonNumber: true, episodeNumber: true },
			}),
		]);
		const next = new Map<string, EpisodePosition>();
		// Load the complete queue once, without pagination or presentation work.
		for (const item of await this.progress.getUserUpNextPositions(userDid))
			next.set(item.showId, item.nextEpisode);
		const pool = new Map<string, Candidate>();
		for (const mediaId of next.keys())
			pool.set(`show:${mediaId}`, { mediaType: "show", mediaId });
		for (const item of list?.items ?? []) {
			if (item.mediaType === "movie" || item.mediaType === "show")
				pool.set(`${item.mediaType}:${item.mediaId}`, {
					mediaType: item.mediaType,
					mediaId: item.mediaId,
				});
		}
		const ended = new AbortController();
		const context: PickerContext = {
			country: user.watchCountry ?? "US",
			serviceIds: query.services?.split(",").map(Number) ?? [],
			budget: watchingBudget(query.minutes),
			today: utcToday(),
			watchedShows: new Set(watches.map((w) => w.showId)),
			watchedEpisodes: new Set(
				watches.map((w) =>
					episodeKey(w.showId, w.seasonNumber, w.episodeNumber),
				),
			),
			next,
			stop: AbortSignal.any([disconnected, ended.signal]),
		};
		const genres = new Set<string>();
		const candidates = [...pool.values()].filter((candidate) =>
			this.isCandidate(candidate, query, context),
		);
		const matches = new Map<Candidate, WatchPickerItemDto>();
		let finished = false;
		// Random order, so the titles an early stop leaves out are random too.
		const scan = async () => {
			const queue = shuffled(candidates);
			const startedAt = nowMs();
			// Bound fan-out rather than sending a user's entire watchlist to TMDB at once.
			for (let offset = 0; offset < queue.length; offset += SCAN_BATCH) {
				// Cached reads can keep the timer below from firing, so check here too.
				const elapsed = nowMs() - startedAt;
				if (
					context.stop.aborted ||
					elapsed >= MAX_SCAN_MS ||
					(matches.size >= ENOUGH_MATCHES && elapsed >= QUICK_SCAN_MS)
				)
					return;
				await Promise.all(
					queue.slice(offset, offset + SCAN_BATCH).map(async (candidate) => {
						const item = await this.session(candidate, query, context, genres);
						if (item && !context.stop.aborted) matches.set(candidate, item);
					}),
				);
			}
			finished = !context.stop.aborted;
		};
		const timer = setTimeout(() => ended.abort(), MAX_SCAN_MS);
		try {
			// A read that hangs must not hold back the matches already found.
			await Promise.race([scan(), aborted(context.stop)]);
		} finally {
			clearTimeout(timer);
			// When one title fails, the others in its batch must stop too.
			ended.abort();
		}
		// An empty answer means "no titles fit", which an unfinished scan can't
		// know. Clients retry a 503, and that goes on from the cached reads.
		if (!finished && !matches.size && !disconnected.aborted)
			throw new ServiceUnavailableException(
				"Finding something to watch is taking longer than usual. Try again.",
			);
		return {
			items: candidates.flatMap((candidate) => matches.get(candidate) ?? []),
			genres: [...genres].sort(),
		};
	}
	/** Whether the filters allow a title, as far as that shows without TMDB. */
	private isCandidate(
		{ mediaType, mediaId }: Candidate,
		query: WatchPickerQueryDto,
		context: PickerContext,
	): boolean {
		if (query.type && query.type !== "both" && query.type !== mediaType)
			return false;
		const continuing =
			mediaType === "show" && context.watchedShows.has(mediaId);
		if (
			(query.progress === "continue" && !continuing) ||
			(query.progress === "start" && continuing)
		)
			return false;
		return !continuing || context.next.has(mediaId);
	}
	private async session(
		candidate: Candidate,
		query: WatchPickerQueryDto,
		context: PickerContext,
		genres: Set<string>,
	): Promise<WatchPickerItemDto | null> {
		const { mediaType, mediaId } = candidate;
		const detail =
			mediaType === "movie"
				? await this.movies.getMovieDetails(mediaId)
				: await this.shows.getShowSummary(mediaId);
		if (context.stop.aborted) return null;
		for (const genre of detail.genres ?? []) genres.add(genre.name);
		if (query.genre && !detail.genres?.some((g) => g.name === query.genre))
			return null;
		const result: WatchPickerItemDto = {
			id: `${mediaType}:${mediaId}`,
			mediaType,
			mediaId,
			title: "title" in detail ? detail.title : detail.name,
			posterPath: detail.poster_path,
			estimated: false,
			minutes: 0,
			episodes: [],
			services: [],
		};
		if ("title" in detail) {
			if (
				!detail.runtime ||
				detail.runtime <= 0 ||
				detail.runtime > context.budget ||
				!detail.release_date ||
				detail.release_date > context.today
			)
				return null;
			const availability = (await this.movies.getWatchProviders(mediaId))
				?.results[context.country];
			const services = (availability?.flatrate ?? []).filter(
				(s) =>
					!context.serviceIds.length ||
					context.serviceIds.includes(s.provider_id),
			);
			if (context.serviceIds.length && !services.length) return null;
			return {
				...result,
				minutes: detail.runtime,
				services,
				watchLink: availability?.link,
			};
		}
		return this.showSession(result, detail, context);
	}
	private async showSession(
		result: WatchPickerItemDto,
		detail: TMDBShow,
		context: PickerContext,
	): Promise<WatchPickerItemDto | null> {
		const start = context.next.get(result.mediaId);
		const fallback = detail.episode_run_time?.find((n) => n > 0);
		const finish = () => (result.episodes.length ? result : null);
		for (const season of (detail.seasons ?? []).toSorted(
			(a, b) => a.season_number - b.season_number,
		)) {
			if (
				season.season_number === 0 ||
				(start && season.season_number < start.seasonNumber)
			)
				continue;
			if (context.stop.aborted) return null;
			const [episodes, availabilityResponse] = await Promise.all([
				this.shows.getSeasonEpisodes(result.mediaId, season.season_number),
				this.shows.getUpNextAvailability(
					result.mediaId,
					season.season_number,
					context.stop,
				),
			]);
			const availability = availabilityResponse.results[context.country];
			const services = (availability?.flatrate ?? []).filter(
				(s) =>
					!context.serviceIds.length ||
					context.serviceIds.includes(s.provider_id),
			);
			if (context.serviceIds.length && !services.length) return finish();
			const knownRuntimes = episodes
				.flatMap((e) => (e.runtime && e.runtime > 0 ? [e.runtime] : []))
				.sort((a, b) => a - b);
			const estimate =
				fallback ?? knownRuntimes[Math.floor(knownRuntimes.length / 2)];
			for (const episode of episodes.toSorted(
				(a, b) => a.episode_number - b.episode_number,
			)) {
				if (
					start &&
					season.season_number === start.seasonNumber &&
					episode.episode_number < start.episodeNumber
				)
					continue;
				if (
					!episode.air_date ||
					episode.air_date > context.today ||
					context.watchedEpisodes.has(
						episodeKey(
							result.mediaId,
							season.season_number,
							episode.episode_number,
						),
					)
				)
					return finish();
				const runtime =
					episode.runtime && episode.runtime > 0 ? episode.runtime : estimate;
				if (!runtime || result.minutes + runtime > context.budget)
					return finish();
				result.minutes += runtime;
				result.estimated ||= !episode.runtime || episode.runtime <= 0;
				result.episodes.push({
					seasonNumber: season.season_number,
					episodeNumber: episode.episode_number,
					name: episode.name,
					serviceIds: services.map((s) => s.provider_id),
				});
				for (const service of services)
					if (
						!result.services.some((s) => s.provider_id === service.provider_id)
					)
						result.services.push(service);
				result.watchLink ??= availability?.link;
			}
		}
		return finish();
	}
}
