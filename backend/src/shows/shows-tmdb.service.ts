import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { BackendEnv } from "../config/env.schema";
import { TMDB_CACHE_STORE } from "../tmdb/tmdb-cache.module";
import type { TmdbCacheStore } from "../tmdb/tmdb-cache.store";
import {
	groupCrewByDepartment,
	sortCrewByJob,
	SUMMARY_CAST_LIMIT,
	summarizeCrew,
	type TMDBCreditsSummary,
	type TMDBFullCredits,
	trimCast,
	trimCrew,
} from "../tmdb/tmdb-credits.util";
import {
	TMDB_DETAIL_CACHE_TTL_MS,
	TMDB_LIST_CACHE_TTL_MS,
	type TmdbAppendableRead,
	TmdbHttpClient,
	tmdbErrorForResponse,
} from "../tmdb/tmdb-http";
import {
	selectBestTMDBTrailer,
	type TMDBTrailer,
	type TMDBVideo,
} from "../tmdb/tmdb-trailer.util";

export interface TMDBSeasonSummary {
	id: number;
	name: string;
	season_number: number;
	episode_count?: number;
	poster_path?: string;
	air_date?: string;
	overview?: string;
	vote_average?: number;
}

export interface TMDBShow {
	episode_run_time?: number[];
	id: number;
	name: string;
	poster_path?: string;
	backdrop_path?: string;
	first_air_date?: string;
	overview?: string;
	genres?: Array<{ id: number; name: string }>;
	number_of_seasons?: number;
	number_of_episodes?: number;
	seasons?: TMDBSeasonSummary[];
	popularity: number;
	vote_average: number;
	vote_count: number;
	next_episode_to_air?: TMDBEpisode | null;
	trailer?: TMDBTrailer;
	created_by?: Array<{ id: number; name: string; profile_path?: string }>;
}

export interface TMDBSearchResponse {
	page: number;
	results: TMDBShow[];
	total_results: number;
	total_pages: number;
}

export interface TMDBCredits {
	cast: {
		id: number;
		name: string;
		character?: string;
		profile_path?: string;
		order: number;
	}[];
	crew: {
		id: number;
		name: string;
		job?: string;
		department?: string;
		profile_path?: string;
	}[];
}

export interface TMDBEpisode {
	runtime?: number;
	id: number;
	name: string;
	episode_number: number;
	season_number: number;
	air_date?: string;
	overview?: string;
	still_path?: string;
	vote_average?: number;
	trailer?: TMDBTrailer;
	crew?: TMDBCredits["crew"];
}

export interface TMDBSeason {
	id: number;
	name: string;
	season_number: number;
	overview?: string;
	poster_path?: string;
	air_date?: string;
	episodes: TMDBEpisode[];
	trailer?: TMDBTrailer;
}

type TMDBSeasonImages = {
	posters: Array<{ file_path: string; iso_639_1: string | null }>;
};

type TMDBVideosResponse = {
	results?: TMDBVideo[];
};

/** Crew jobs hoisted to the front of a show's or episode's crew list. */
const KEY_CREW_JOBS = [
	"Creator",
	"Director",
	"Producer",
	"Executive Producer",
	"Screenplay",
	"Writer",
	"Original Music Composer",
	"Composer",
];

export interface WatchProvider {
	logo_path: string;
	provider_id: number;
	provider_name: string;
	display_priority: number;
}

export interface WatchProvidersResult {
	link: string;
	flatrate?: WatchProvider[];
	rent?: WatchProvider[];
	buy?: WatchProvider[];
	ads?: WatchProvider[];
	free?: WatchProvider[];
}

export interface WatchProvidersResponse {
	id: number;
	results: Record<string, WatchProvidersResult>;
}

function isSeasonImages(block: unknown): boolean {
	return (
		typeof block === "object" &&
		block !== null &&
		"posters" in block &&
		Array.isArray(block.posters)
	);
}

/** TMDB's default poster may be in any language when English is absent. */
function pickSeasonPoster({ posters }: TMDBSeasonImages): string | undefined {
	return (
		posters.find((poster) => poster.iso_639_1 === "en") ??
		posters.find((poster) => poster.iso_639_1 === null)
	)?.file_path;
}

@Injectable()
export class ShowsTmdbService {
	private readonly logger = new Logger(ShowsTmdbService.name);
	private readonly tmdbApiKey: string;
	private readonly tmdbBaseUrl = "https://api.themoviedb.org/3";
	private readonly http: TmdbHttpClient;

	constructor(
		private config: BackendEnv,
		@Optional() @Inject(TMDB_CACHE_STORE) cacheStore?: TmdbCacheStore,
	) {
		this.tmdbApiKey = this.config.TMDB_API_KEY ?? "";
		this.http = new TmdbHttpClient(
			this.tmdbApiKey,
			ShowsTmdbService.name,
			cacheStore,
		);
	}

	async searchShows(
		query: string,
		page: number = 1,
	): Promise<TMDBSearchResponse> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/search/tv?api_key=${this.tmdbApiKey}&query=${encodeURIComponent(query)}&page=${page}`,
			`search:tv:${query}:${page}`,
			TMDB_LIST_CACHE_TTL_MS,
		);

		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Failed to search shows");
		}

		return response.json<TMDBSearchResponse>();
	}

	/** Popular series premiering in a date range. */
	async discoverPremieresBetween(
		start: string,
		end: string,
	): Promise<TMDBShow[]> {
		const url = new URL(`${this.tmdbBaseUrl}/discover/tv`);
		url.searchParams.set("api_key", this.tmdbApiKey);
		url.searchParams.set("sort_by", "popularity.desc");
		url.searchParams.set("first_air_date.gte", start);
		url.searchParams.set("first_air_date.lte", end);
		const response = await this.http.fetchCached(
			url.toString(),
			`notifications:show:${start}:${end}`,
		);
		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Failed to discover show premieres");
		}
		return (await response.json<TMDBSearchResponse>()).results;
	}

	async discoverShows(
		sortBy: string = "popularity.desc",
		page: number = 1,
		year?: number,
		genreId?: number,
	): Promise<TMDBSearchResponse> {
		let url = `${this.tmdbBaseUrl}/discover/tv?api_key=${this.tmdbApiKey}&sort_by=${sortBy}&page=${page}`;

		if (year) {
			url += `&first_air_date_year=${year}`;
		}

		if (genreId) url += `&with_genres=${genreId}`;

		const response = await this.http.fetchCached(
			url,
			`discover:tv:${sortBy}:${page}:${year ?? ""}:${genreId ?? ""}`,
			TMDB_LIST_CACHE_TTL_MS,
		);

		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Failed to discover shows");
		}

		return response.json<TMDBSearchResponse>();
	}

	/**
	 * TMDB's per-title recommendations, falling back to /similar when
	 * recommendations come back empty (common for obscure or brand-new titles).
	 */
	async getRecommendations(
		showId: string,
		page: number = 1,
	): Promise<TMDBSearchResponse> {
		const recs = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}/recommendations?api_key=${this.tmdbApiKey}&page=${page}`,
			`tv:recommendations:${showId}:${page}`,
			TMDB_LIST_CACHE_TTL_MS,
		);
		if (recs.ok) {
			const data = await recs.json<TMDBSearchResponse>();
			if (data.results.length > 0) return data;
		}

		const similar = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}/similar?api_key=${this.tmdbApiKey}&page=${page}`,
			`tv:similar:${showId}:${page}`,
			TMDB_LIST_CACHE_TTL_MS,
		);
		if (!similar.ok) {
			throw tmdbErrorForResponse(similar, "Failed to fetch recommendations");
		}
		return similar.json<TMDBSearchResponse>();
	}

	private fetchShow(showId: string, fresh?: boolean) {
		return this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}?api_key=${this.tmdbApiKey}`,
			`tv:detail:${showId}`,
			TMDB_DETAIL_CACHE_TTL_MS,
			{ fresh },
		);
	}

	private fetchSeason(showId: string, seasonNumber: number, fresh?: boolean) {
		return this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}/season/${seasonNumber}?api_key=${this.tmdbApiKey}`,
			`tv:season:detail:${showId}:${seasonNumber}`,
			TMDB_DETAIL_CACHE_TTL_MS,
			{ fresh },
		);
	}

	/**
	 * The show as TMDB returns it, in one read: no trailer, and its Seasons keep
	 * TMDB's default posters. For callers that go through many shows.
	 */
	async getShowSummary(showId: string): Promise<TMDBShow> {
		const response = await this.fetchShow(showId);
		if (!response.ok) throw tmdbErrorForResponse(response, "Show not found");
		return response.json<TMDBShow>();
	}

	/** A Season's episodes in one read, without its trailer and poster. */
	async getSeasonEpisodes(
		showId: string,
		seasonNumber: number,
	): Promise<TMDBEpisode[]> {
		const response = await this.fetchSeason(showId, seasonNumber);
		if (!response.ok) throw tmdbErrorForResponse(response, "Season not found");
		return (await response.json<TMDBSeason>()).episodes;
	}

	/**
	 * `fresh` reads the show itself from TMDB instead of the cache; pass it
	 * when the result is persisted (see `TmdbHttpClient.fetchCached`). A fresh
	 * read also fails when a Season poster cannot be read, so the catalogue
	 * never stores a stand-in; other readers get TMDB's default poster.
	 */
	async getShowDetails(
		showId: string,
		options: { fresh?: boolean } = {},
	): Promise<TMDBShow> {
		const [detailResponse, videosResponse] = await Promise.all([
			this.fetchShow(showId, options.fresh),
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}/videos?api_key=${this.tmdbApiKey}`,
				`tv:videos:${showId}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
		]);

		if (!detailResponse.ok) {
			throw tmdbErrorForResponse(detailResponse, "Show not found");
		}

		const show = await detailResponse.json<TMDBShow>();
		const videosData = videosResponse.ok
			? await videosResponse.json<TMDBVideosResponse>()
			: undefined;

		const posters = await this.getSeasonPosters(
			showId,
			(show.seasons ?? []).filter((season) => season.poster_path),
			options.fresh,
		);

		return {
			...show,
			seasons: show.seasons?.map((season) => ({
				...season,
				poster_path: posters.get(season.season_number) ?? show.poster_path,
			})),
			trailer: selectBestTMDBTrailer(videosData?.results, "show"),
		};
	}

	private async fetchCredits(showId: string): Promise<TMDBCredits | null> {
		const [response, detailResponse] = await Promise.all([
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}/credits?api_key=${this.tmdbApiKey}`,
				`tv:credits:${showId}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
			// TMDB lists a show's creators under created_by on the detail endpoint —
			// /credits has no "Creator" job at all, so without this the clients fall
			// back to naming an executive producer as the creator.
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}?api_key=${this.tmdbApiKey}`,
				`tv:detail:${showId}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
		]);

		if (!response.ok) {
			this.logger.warn(`Failed to fetch credits for show ${showId}`);
			return null;
		}

		const data = await response.json<TMDBCredits>();
		const createdBy = detailResponse.ok
			? ((await detailResponse.json<TMDBShow>()).created_by ?? [])
			: [];

		const sortedCast = trimCast(data.cast).sort(
			(a, b) => (a.order || 0) - (b.order || 0),
		);
		const crew = [
			...createdBy.map((person) => ({
				id: person.id,
				name: person.name,
				profile_path: person.profile_path,
				job: "Creator",
				department: "Writing",
			})),
			...trimCrew(data.crew),
		];

		return {
			cast: sortedCast,
			crew: sortCrewByJob(crew, KEY_CREW_JOBS),
		};
	}

	/** Summary for the detail page: top billing and key jobs, plus the totals. */
	async getShowCredits(showId: string): Promise<TMDBCreditsSummary | null> {
		const data = await this.fetchCredits(showId);
		if (!data) return null;

		return {
			cast: data.cast.slice(0, SUMMARY_CAST_LIMIT),
			crew: summarizeCrew(data.crew, KEY_CREW_JOBS),
			cast_total: data.cast.length,
			crew_total: data.crew.length,
		};
	}

	/** Everything, grouped by department, for the expanded credits view. */
	async getFullShowCredits(showId: string): Promise<TMDBFullCredits | null> {
		const data = await this.fetchCredits(showId);
		if (!data) return null;

		return {
			cast: data.cast,
			crew: groupCrewByDepartment(data.crew),
		};
	}

	/**
	 * Suitable posters by Season number, read together. An unreadable one fails
	 * the call when `strict`; otherwise that Season keeps TMDB's default.
	 */
	private async getSeasonPosters(
		showId: string,
		seasons: TMDBSeasonSummary[],
		strict = false,
	): Promise<Map<number, string | undefined>> {
		const results = await this.http.fetchCachedAppended(
			`${this.tmdbBaseUrl}/tv/${showId}?api_key=${this.tmdbApiKey}&include_image_language=en,null`,
			seasons.map((season) =>
				this.seasonImagesRead(showId, season.season_number),
			),
			TMDB_DETAIL_CACHE_TTL_MS,
			{ isValid: isSeasonImages, notFoundValue: { posters: [] } },
		);

		const posters = new Map<number, string | undefined>();
		const unread: number[] = [];
		for (const [index, season] of seasons.entries()) {
			const result = results[index];
			if (result.status === "fulfilled" && result.value.ok) {
				posters.set(
					season.season_number,
					pickSeasonPoster(await result.value.json<TMDBSeasonImages>()),
				);
				continue;
			}
			if (strict) {
				throw result.status === "rejected"
					? result.reason
					: tmdbErrorForResponse(result.value, "Failed to fetch season images");
			}
			posters.set(season.season_number, season.poster_path);
			unread.push(season.season_number);
		}
		if (unread.length > 0) {
			this.logger.warn(
				`Using TMDB's default poster for seasons ${unread.join(", ")} of show ${showId}: their images could not be read`,
			);
		}
		return posters;
	}

	private async getSeasonPoster(
		showId: string,
		seasonNumber: number,
	): Promise<string | undefined> {
		const { url, cacheKey } = this.seasonImagesRead(showId, seasonNumber);
		const response = await this.http.fetchCached(
			url,
			cacheKey,
			TMDB_DETAIL_CACHE_TTL_MS,
			{ notFoundValue: { posters: [] } },
		);
		if (!response.ok)
			throw tmdbErrorForResponse(response, "Failed to fetch season images");
		return pickSeasonPoster(await response.json<TMDBSeasonImages>());
	}

	private seasonImagesRead(
		showId: string,
		seasonNumber: number,
	): TmdbAppendableRead {
		const path = `season/${seasonNumber}/images`;
		return {
			path,
			url: `${this.tmdbBaseUrl}/tv/${showId}/${path}?api_key=${this.tmdbApiKey}&include_image_language=en,null`,
			cacheKey: `tv:season:images:en:${showId}:${seasonNumber}`,
		};
	}

	/** `fresh` as in {@link getShowDetails}; covers the season and its episodes. */
	async getSeasonDetails(
		showId: string,
		seasonNumber: number,
		options: { fresh?: boolean } = {},
	): Promise<TMDBSeason> {
		const [detailResponse, videosResponse] = await Promise.all([
			this.fetchSeason(showId, seasonNumber, options.fresh),
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}/season/${seasonNumber}/videos?api_key=${this.tmdbApiKey}`,
				`tv:season:videos:${showId}:${seasonNumber}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
		]);
		if (!detailResponse.ok) {
			throw tmdbErrorForResponse(detailResponse, "Season not found");
		}
		const season = await detailResponse.json<TMDBSeason>();
		const videosData = videosResponse.ok
			? await videosResponse.json<TMDBVideosResponse>()
			: undefined;
		return {
			...season,
			poster_path: season.poster_path
				? ((await this.getSeasonPoster(showId, seasonNumber)) ??
					(await this.getShowDetails(showId)).poster_path)
				: season.poster_path,
			trailer: selectBestTMDBTrailer(videosData?.results, "season"),
		};
	}

	async getEpisodeDetails(
		showId: string,
		seasonNumber: number,
		episodeNumber: number,
	): Promise<TMDBEpisode> {
		const [detailResponse, videosResponse] = await Promise.all([
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}/season/${seasonNumber}/episode/${episodeNumber}?api_key=${this.tmdbApiKey}`,
				`tv:episode:detail:${showId}:${seasonNumber}:${episodeNumber}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
			this.http.fetchCached(
				`${this.tmdbBaseUrl}/tv/${showId}/season/${seasonNumber}/episode/${episodeNumber}/videos?api_key=${this.tmdbApiKey}`,
				`tv:episode:videos:${showId}:${seasonNumber}:${episodeNumber}`,
				TMDB_DETAIL_CACHE_TTL_MS,
			),
		]);
		if (!detailResponse.ok) {
			throw tmdbErrorForResponse(detailResponse, "Episode not found");
		}
		const episode = await detailResponse.json<TMDBEpisode>();
		const videosData = videosResponse.ok
			? await videosResponse.json<TMDBVideosResponse>()
			: undefined;
		return {
			...episode,
			crew: sortCrewByJob(episode.crew, KEY_CREW_JOBS),
			trailer: selectBestTMDBTrailer(videosData?.results, "episode"),
		};
	}

	async getEpisodeContext(
		showId: string,
		seasonNumber: number,
		episodeNumber: number,
	): Promise<{
		previous: { seasonNumber: number; episodeNumber: number } | null;
		next: { seasonNumber: number; episodeNumber: number } | null;
	}> {
		const show = await this.getShowDetails(showId);
		const numberOfSeasons = show.number_of_seasons || 1;

		let previous: { seasonNumber: number; episodeNumber: number } | null = null;
		let next: { seasonNumber: number; episodeNumber: number } | null = null;

		const currentSeason = await this.getSeasonDetails(showId, seasonNumber);
		const currentEpisodes = this.getNavigableEpisodes(
			currentSeason.episodes || [],
		);

		let prevInCurrentSeason: TMDBEpisode | undefined;
		let nextInCurrentSeason: TMDBEpisode | undefined;
		for (const episode of currentEpisodes) {
			if (
				episode.episode_number < episodeNumber &&
				(!prevInCurrentSeason ||
					episode.episode_number > prevInCurrentSeason.episode_number)
			) {
				prevInCurrentSeason = episode;
			}
			if (
				episode.episode_number > episodeNumber &&
				(!nextInCurrentSeason ||
					episode.episode_number < nextInCurrentSeason.episode_number)
			) {
				nextInCurrentSeason = episode;
			}
		}
		if (prevInCurrentSeason) {
			previous = {
				seasonNumber,
				episodeNumber: prevInCurrentSeason.episode_number,
			};
		} else if (seasonNumber > 1) {
			for (let s = seasonNumber - 1; s >= 1; s--) {
				const prevSeason = await this.getSeasonDetails(showId, s);
				const prevEpisodes = this.getNavigableEpisodes(
					prevSeason.episodes || [],
				);
				if (prevEpisodes.length > 0) {
					const lastEpisode = prevEpisodes.reduce((max, ep) =>
						ep.episode_number > max.episode_number ? ep : max,
					);
					if (lastEpisode) {
						previous = {
							seasonNumber: s,
							episodeNumber: lastEpisode.episode_number,
						};
						break;
					}
				}
			}
		}

		if (nextInCurrentSeason) {
			next = {
				seasonNumber,
				episodeNumber: nextInCurrentSeason.episode_number,
			};
		} else {
			for (let s = seasonNumber + 1; s <= numberOfSeasons; s++) {
				if (s === 0) {
					continue;
				}

				const nextSeason = await this.getSeasonDetails(showId, s);
				const nextEpisodes = this.getNavigableEpisodes(
					nextSeason.episodes || [],
				);
				if (nextEpisodes.length > 0) {
					const firstEpisode = nextEpisodes.reduce((min, ep) =>
						ep.episode_number < min.episode_number ? ep : min,
					);
					if (firstEpisode) {
						next = {
							seasonNumber: s,
							episodeNumber: firstEpisode.episode_number,
						};
						break;
					}
				}
			}
		}

		return { previous, next };
	}

	async getWatchProviders(
		showId: string,
	): Promise<WatchProvidersResponse | null> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}/watch/providers?api_key=${this.tmdbApiKey}`,
			`tv:watchProviders:${showId}`,
			TMDB_DETAIL_CACHE_TTL_MS,
		);

		if (!response.ok) {
			this.logger.warn(`Failed to fetch watch providers for show ${showId}`);
			return null;
		}

		return response.json<WatchProvidersResponse>();
	}

	/**
	 * Season data wins even when it has no flat-rate offers in this country.
	 * Once `stop` aborts, the show is not read either: the caller no longer uses
	 * the answer, which is then the empty season.
	 */
	async getUpNextAvailability(
		showId: string,
		seasonNumber: number,
		stop?: AbortSignal,
	) {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/tv/${showId}/season/${seasonNumber}/watch/providers?api_key=${this.tmdbApiKey}`,
			`tv:season:watchProviders:${showId}:${seasonNumber}`,
			TMDB_DETAIL_CACHE_TTL_MS,
			{ notFoundValue: { results: {} } },
		);
		if (!response.ok) {
			throw tmdbErrorForResponse(
				response,
				"Failed to fetch season availability",
			);
		}
		const season = await response.json<WatchProvidersResponse>();
		if (Object.keys(season.results).length > 0 || stop?.aborted) return season;

		const show = await this.getWatchProviders(showId);
		if (!show) throw new Error("Failed to fetch show availability");
		return show;
	}

	private getNavigableEpisodes(episodes: TMDBEpisode[]): TMDBEpisode[] {
		return episodes.filter((episode) => this.isNavigableEpisode(episode));
	}

	private isNavigableEpisode(episode: TMDBEpisode): boolean {
		// Exclude specials / bonus content (season 0)
		return episode.season_number !== 0;
	}
}
