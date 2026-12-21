import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { BackendEnv } from "../config/env.schema";
import { TMDB_CACHE_STORE } from "../tmdb/tmdb-cache.module";
import type { TmdbCacheStore } from "../tmdb/tmdb-cache.store";
import {
	TMDB_DETAIL_CACHE_TTL_MS,
	TMDB_LIST_CACHE_TTL_MS,
	TmdbHttpClient,
	TmdbServiceError,
	tmdbErrorForResponse,
} from "../tmdb/tmdb-http";
import type { PersonFilmographyItemDto } from "./dto/person.dto";
import { epochMs } from "../common/time";

export interface TMDBPerson {
	id: number;
	name: string;
	profile_path?: string;
	biography?: string;
	birthday?: string;
	deathday?: string;
	place_of_birth?: string;
	known_for_department?: string;
	popularity?: number;
}

export interface TMDBPersonSearchResponse {
	page: number;
	results: TMDBPerson[];
	total_results: number;
	total_pages: number;
}

export interface TMDBMovieCredit {
	id: number;
	title: string;
	poster_path?: string;
	backdrop_path?: string;
	release_date?: string;
	vote_average?: number;
	character?: string;
	job?: string;
	department?: string;
	order?: number;
}

export interface TMDBTvCredit {
	id: number;
	name: string;
	poster_path?: string;
	backdrop_path?: string;
	first_air_date?: string;
	vote_average?: number;
	character?: string;
	job?: string;
	department?: string;
	order?: number;
}

export interface TMDBMovieCreditsResponse {
	cast: TMDBMovieCredit[];
	crew: TMDBMovieCredit[];
}

export interface TMDBTvCreditsResponse {
	cast: TMDBTvCredit[];
	crew: TMDBTvCredit[];
}

@Injectable()
export class PeopleTmdbService {
	private readonly logger = new Logger(PeopleTmdbService.name);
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
			PeopleTmdbService.name,
			cacheStore,
		);
	}

	async searchPeople(
		query: string,
		page: number = 1,
	): Promise<TMDBPersonSearchResponse> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/search/person?api_key=${this.tmdbApiKey}&query=${encodeURIComponent(query)}&page=${page}`,
			`person:search:${query}:${page}`,
			TMDB_LIST_CACHE_TTL_MS,
		);

		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Failed to search people");
		}

		return response.json<TMDBPersonSearchResponse>();
	}

	async getPersonDetails(personId: string): Promise<TMDBPerson> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/person/${personId}?api_key=${this.tmdbApiKey}`,
			`person:detail:${personId}`,
			TMDB_DETAIL_CACHE_TTL_MS,
		);

		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Person not found");
		}

		return response.json<TMDBPerson>();
	}

	async getPersonMovieCredits(
		personId: string,
	): Promise<TMDBMovieCreditsResponse> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/person/${personId}/movie_credits?api_key=${this.tmdbApiKey}`,
			`person:movieCredits:${personId}`,
			TMDB_DETAIL_CACHE_TTL_MS,
		);

		if (!response.ok) {
			this.logger.warn(`Failed to fetch movie credits for person ${personId}`);
			return { cast: [], crew: [] };
		}

		return response.json<TMDBMovieCreditsResponse>();
	}

	async getPersonTvCredits(personId: string): Promise<TMDBTvCreditsResponse> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/person/${personId}/tv_credits?api_key=${this.tmdbApiKey}`,
			`person:tvCredits:${personId}`,
			TMDB_DETAIL_CACHE_TTL_MS,
		);

		if (!response.ok) {
			this.logger.warn(`Failed to fetch TV credits for person ${personId}`);
			return { cast: [], crew: [] };
		}

		return response.json<TMDBTvCreditsResponse>();
	}

	async getCombinedFilmography(
		personId: string,
	): Promise<PersonFilmographyItemDto[]> {
		const [movieCredits, tvCredits, person] = await Promise.all([
			this.getPersonMovieCredits(personId),
			this.getPersonTvCredits(personId),
			// The department only ranks credits, so a TMDB outage here must not hide them.
			this.getPersonDetails(personId).catch((error: unknown) => {
				if (!(error instanceof TmdbServiceError)) throw error;
				this.logger.warn(
					`Failed to fetch department for person ${personId}; keeping date order`,
				);
				return null;
			}),
		]);

		// Use a Map to deduplicate and merge cast/crew credits
		const itemsMap = new Map<string, PersonFilmographyItemDto>();

		// Helper to get or create item
		const getOrCreateItem = (
			key: string,
			baseItem: Omit<PersonFilmographyItemDto, "roles">,
		): PersonFilmographyItemDto => {
			if (!itemsMap.has(key)) {
				const item = { ...baseItem, roles: [] };
				itemsMap.set(key, item);
				return item;
			}
			return itemsMap.get(key) as PersonFilmographyItemDto;
		};

		// Process movie cast credits
		for (const credit of movieCredits.cast) {
			const key = `movie-${credit.id}`;
			const item = getOrCreateItem(key, {
				id: credit.id,
				media_type: "movie",
				title: credit.title,
				poster_path: credit.poster_path,
				backdrop_path: credit.backdrop_path,
				release_date: credit.release_date,
				vote_average: credit.vote_average,
			});
			item.roles?.push({
				type: "cast",
				character: credit.character,
				order: credit.order,
			});
		}

		// Process movie crew credits
		for (const credit of movieCredits.crew) {
			const key = `movie-${credit.id}`;
			const item = getOrCreateItem(key, {
				id: credit.id,
				media_type: "movie",
				title: credit.title,
				poster_path: credit.poster_path,
				backdrop_path: credit.backdrop_path,
				release_date: credit.release_date,
				vote_average: credit.vote_average,
			});
			item.roles?.push({
				type: "crew",
				job: credit.job,
				department: credit.department,
			});
		}

		// Process TV cast credits
		for (const credit of tvCredits.cast) {
			const key = `tv-${credit.id}`;
			const item = getOrCreateItem(key, {
				id: credit.id,
				media_type: "tv",
				title: credit.name,
				poster_path: credit.poster_path,
				backdrop_path: credit.backdrop_path,
				first_air_date: credit.first_air_date,
				vote_average: credit.vote_average,
			});
			item.roles?.push({
				type: "cast",
				character: credit.character,
				order: credit.order,
			});
		}

		// Process TV crew credits
		for (const credit of tvCredits.crew) {
			const key = `tv-${credit.id}`;
			const item = getOrCreateItem(key, {
				id: credit.id,
				media_type: "tv",
				title: credit.name,
				poster_path: credit.poster_path,
				backdrop_path: credit.backdrop_path,
				first_air_date: credit.first_air_date,
				vote_average: credit.vote_average,
			});
			item.roles?.push({
				type: "crew",
				job: credit.job,
				department: credit.department,
			});
		}

		// Convert map to array and sort roles for each item
		const allItems = Array.from(itemsMap.values());

		for (const item of allItems) {
			if (item.roles && item.roles.length > 0) {
				// Sort roles: cast first (by order), then crew (alphabetically by job)
				item.roles.sort((a, b) => {
					// Cast roles come first
					if (a.type === "cast" && b.type !== "cast") return -1;
					if (a.type !== "cast" && b.type === "cast") return 1;

					// For cast roles, sort by order (lower order = higher billing)
					if (a.type === "cast" && b.type === "cast") {
						const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
						const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
						return orderA - orderB;
					}

					// For crew roles, sort alphabetically by job
					const jobA = a.job ?? "";
					const jobB = b.job ?? "";
					return jobA.localeCompare(jobB);
				});

				// Set legacy fields from first role for backward compatibility
				const firstRole = item.roles[0];
				if (firstRole.type === "cast") {
					item.character = firstRole.character;
					item.order = firstRole.order;
				} else {
					item.job = firstRole.job;
					item.department = firstRole.department;
				}
			}
		}

		// Rank before pagination so recent appearances cannot bury a director's films.
		const directedFilms = new Set(
			person?.known_for_department === "Directing"
				? movieCredits.crew
						.filter((credit) => credit.job === "Director")
						.map((credit) => credit.id)
				: [],
		);
		const directed = (item: PersonFilmographyItemDto) =>
			item.media_type === "movie" && directedFilms.has(item.id);
		allItems.sort((a, b) => {
			if (directed(a) !== directed(b)) return directed(a) ? -1 : 1;
			const dateA = a.release_date || a.first_air_date || "";
			const dateB = b.release_date || b.first_air_date || "";

			if (!dateA && !dateB) return 0;
			if (!dateA) return 1; // Unknown dates go to the end
			if (!dateB) return -1;

			return epochMs(dateB) - epochMs(dateA);
		});

		return allItems;
	}
}
