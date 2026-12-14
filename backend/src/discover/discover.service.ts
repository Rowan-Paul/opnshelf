import { publicWatchOwnerSql } from "../privacy/watch-access";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { BackendEnv } from "../config/env.schema";
import { TMDB_CACHE_STORE } from "../tmdb/tmdb-cache.module";
import type { TmdbCacheStore } from "../tmdb/tmdb-cache.store";
import { Prisma } from "../generated/client";
import { MoviesService } from "../movies/movies.service";
import { PrismaService } from "../prisma/prisma.service";
import { UnifiedSearchResultDto } from "../search/dto/search.dto";
import { ShowsService } from "../shows/shows.service";
import {
	normalizeCountry,
	StreamingServicesService,
} from "../streaming-services/streaming-services.service";
import {
	TMDB_LIST_CACHE_TTL_MS,
	TmdbHttpClient,
	tmdbErrorForResponse,
} from "../tmdb/tmdb-http";
import {
	type BecauseYouWatchedRowDto,
	type DiscoverSectionResponseDto,
	type PopularOnYourServicesResponseDto,
} from "./dto/discover.dto";

/** Raw TMDB list item (movie, show, or mixed trending entry). */
interface RawTmdbItem {
	id: number;
	media_type?: string;
	title?: string;
	name?: string;
	poster_path?: string;
	backdrop_path?: string;
	release_date?: string;
	first_air_date?: string;
	overview?: string;
	popularity?: number;
	vote_average?: number;
	vote_count?: number;
}

/** A title surfaced from the local follow graph. */
interface FromFollowsRow {
	id: string;
	media_type: "movie" | "tv";
	title: string;
	poster_path: string | null;
	backdrop_path: string | null;
	year: number | null;
}

const SECTION_LIMIT = 20;
const ONBOARDING_ALL_TIME_LIMIT = 14;
const ONBOARDING_CURRENT_LIMIT = SECTION_LIMIT - ONBOARDING_ALL_TIME_LIMIT;
const SEED_COUNT = 3;
const HIGH_RATING = 7;

@Injectable()
export class DiscoverService {
	private readonly tmdbApiKey: string;
	private readonly tmdbBaseUrl = "https://api.themoviedb.org/3";
	private readonly http: TmdbHttpClient;

	constructor(
		private readonly prisma: PrismaService,
		private readonly moviesService: MoviesService,
		private readonly showsService: ShowsService,
		private readonly streamingServices: StreamingServicesService,
		config: BackendEnv,
		@Optional() @Inject(TMDB_CACHE_STORE) cacheStore?: TmdbCacheStore,
	) {
		this.tmdbApiKey = config.TMDB_API_KEY ?? "";
		this.http = new TmdbHttpClient(
			this.tmdbApiKey,
			DiscoverService.name,
			cacheStore,
		);
	}

	/** One mixed movie/show row per saved service available in the watch country. */
	async popularOnYourServices(
		viewerDid: string,
	): Promise<PopularOnYourServicesResponseDto> {
		const user = await this.prisma.user.findUnique({
			where: { did: viewerDid },
			select: { watchCountry: true, streamingServiceIds: true },
		});
		if (!user?.streamingServiceIds.length) return { rows: [] };
		const country = normalizeCountry(user.watchCountry);
		const catalogue = await this.streamingServices.listForCountry(country);
		const selected = catalogue.services.filter((service) =>
			user.streamingServiceIds.includes(service.id),
		);
		const rows = await Promise.all(
			selected.map(async (service) => {
				const params = new URLSearchParams({
					api_key: this.tmdbApiKey,
					watch_region: country,
					with_watch_providers: String(service.id),
					with_watch_monetization_types: "flatrate",
					sort_by: "popularity.desc",
					include_adult: "false",
					page: "1",
				});
				const [movies, shows] = await Promise.all(
					(["movie", "tv"] as const).map(async (mediaType) => {
						const response = await this.http.fetchCached(
							`${this.tmdbBaseUrl}/discover/${mediaType}?${params}`,
							`discover:services:${mediaType}:${country}:${service.id}`,
							TMDB_LIST_CACHE_TTL_MS,
						);
						if (!response.ok)
							throw tmdbErrorForResponse(
								response,
								"Failed to fetch popular titles on your services",
							);
						const data = await response.json<{ results: RawTmdbItem[] }>();
						return validItems(data.results, mediaType);
					}),
				);
				return {
					serviceId: service.id,
					serviceName: service.name,
					items: interleaveByMediaType(movies, shows)
						.slice(0, SECTION_LIMIT)
						.map((item) => mapTmdbItem(item, item.media_type)),
				};
			}),
		);
		return { rows: rows.filter((row) => row.items.length > 0) };
	}

	/** Globally trending movies + shows this week (no personalization). */
	async trending(): Promise<DiscoverSectionResponseDto> {
		const response = await this.http.fetchCached(
			`${this.tmdbBaseUrl}/trending/all/week?api_key=${this.tmdbApiKey}`,
			"trending:all:week",
			TMDB_LIST_CACHE_TTL_MS,
		);
		if (!response.ok) {
			throw tmdbErrorForResponse(response, "Failed to fetch trending");
		}
		const data = await response.json<{ results: RawTmdbItem[] }>();
		const results = data.results
			.filter((item) => item.media_type === "movie" || item.media_type === "tv")
			.slice(0, SECTION_LIMIT)
			.map((item) =>
				mapTmdbItem(item, item.media_type === "tv" ? "tv" : "movie"),
			);
		return { items: results };
	}

	/**
	 * A stable onboarding deck weighted toward recognizable titles while still
	 * including titles that are current this week.
	 */
	async onboarding(): Promise<DiscoverSectionResponseDto> {
		const fetchResults = async (url: string, cacheKey: string) => {
			const response = await this.http.fetchCached(
				url,
				cacheKey,
				TMDB_LIST_CACHE_TTL_MS,
			);
			if (!response.ok) {
				throw tmdbErrorForResponse(
					response,
					"Failed to fetch onboarding titles",
				);
			}
			return (await response.json<{ results: RawTmdbItem[] }>()).results;
		};
		const sources = await Promise.allSettled([
			fetchResults(
				`${this.tmdbBaseUrl}/discover/movie?api_key=${this.tmdbApiKey}&sort_by=vote_count.desc&include_adult=false&page=1`,
				"onboarding:all-time:movies",
			),
			fetchResults(
				`${this.tmdbBaseUrl}/discover/tv?api_key=${this.tmdbApiKey}&sort_by=vote_count.desc&include_adult=false&page=1`,
				"onboarding:all-time:shows",
			),
			fetchResults(
				`${this.tmdbBaseUrl}/trending/all/week?api_key=${this.tmdbApiKey}`,
				"onboarding:trending:all:week",
			),
		]);
		const failures = sources.filter(
			(source): source is PromiseRejectedResult => source.status === "rejected",
		);
		if (failures.length === sources.length) {
			throw (
				failures[0]?.reason ?? new Error("Failed to fetch onboarding titles")
			);
		}
		const sourceItems = (index: number): RawTmdbItem[] =>
			sources[index].status === "fulfilled" ? sources[index].value : [];

		const allTime = interleaveByMediaType(
			validItems(sourceItems(0), "movie"),
			validItems(sourceItems(1), "tv"),
		);
		const selectedAllTime = allTime.slice(0, ONBOARDING_ALL_TIME_LIMIT);
		const used = new Set(selectedAllTime.map(itemKey));
		const allCurrent = dedupeItems(
			sourceItems(2).filter(isValidMixedItem),
			used,
		);
		const selectedCurrent = allCurrent.slice(0, ONBOARDING_CURRENT_LIMIT);
		const selected = [...selectedAllTime, ...selectedCurrent];
		const selectedKeys = new Set(selected.map(itemKey));
		const backfill = dedupeItems(
			[
				...allTime.slice(ONBOARDING_ALL_TIME_LIMIT),
				...allCurrent.slice(ONBOARDING_CURRENT_LIMIT),
			],
			selectedKeys,
		).slice(0, SECTION_LIMIT - selected.length);

		const results = mergeOnboardingSources(selectedAllTime, [
			...selectedCurrent,
			...backfill,
		])
			.slice(0, SECTION_LIMIT)
			.map((item) => mapTmdbItem(item, item.media_type as "movie" | "tv"));
		return { items: results };
	}

	/**
	 * Titles the people you follow watched or rated >=7 that you haven't
	 * tracked, watchlisted, or rated yourself — ranked by how many distinct
	 * follows engaged, tiebroken by recency.
	 */
	async fromFollows(viewerDid: string): Promise<DiscoverSectionResponseDto> {
		const follows = await this.prisma.follow.findMany({
			where: { followerDid: viewerDid },
			select: { followingDid: true },
		});
		const followedDids = follows.map((f) => f.followingDid);
		if (followedDids.length === 0) return { items: [] };

		const dids = Prisma.join(followedDids.map((d) => Prisma.sql`${d}`));

		const movieRows = await this.prisma.$queryRaw<FromFollowsRow[]>(Prisma.sql`
			SELECT m."movieId" AS id, 'movie' AS media_type, m.title AS title,
				m."posterPath" AS poster_path, m."backdropPath" AS backdrop_path,
				m."releaseYear" AS year
			FROM (
				SELECT "userDid" AS uid, "movieId" AS mid, "watchedDate" AS at
					FROM "TrackedMovie"
					WHERE "userDid" IN (${dids}) AND status = 'watched' AND ${publicWatchOwnerSql(Prisma.sql`"TrackedMovie"."userDid"`)}
				UNION ALL
				SELECT "userDid" AS uid, "mediaId" AS mid, "updatedAt" AS at
					FROM "Rating"
					WHERE "userDid" IN (${dids}) AND "mediaType" = 'movie'
						AND rating >= ${HIGH_RATING}
			) e
			JOIN "Movie" m ON m."movieId" = e.mid
			WHERE e.mid NOT IN (SELECT "movieId" FROM "TrackedMovie" WHERE "userDid" = ${viewerDid})
				AND e.mid NOT IN (SELECT "mediaId" FROM "Rating" WHERE "userDid" = ${viewerDid} AND "mediaType" = 'movie')
				AND e.mid NOT IN (
					SELECT li."mediaId" FROM "ListItem" li
					JOIN "List" l ON l.id = li."listId"
					WHERE l."userDid" = ${viewerDid} AND li."mediaType" = 'movie'
				)
			GROUP BY m."movieId", m.title, m."posterPath", m."backdropPath", m."releaseYear"
			ORDER BY COUNT(DISTINCT e.uid) DESC, MAX(e.at) DESC NULLS LAST
			LIMIT ${SECTION_LIMIT}
		`);

		const showRows = await this.prisma.$queryRaw<FromFollowsRow[]>(Prisma.sql`
			SELECT s."showId" AS id, 'tv' AS media_type, s.title AS title,
				s."posterPath" AS poster_path, s."backdropPath" AS backdrop_path,
				s."firstAirYear" AS year
			FROM (
				SELECT "userDid" AS uid, "showId" AS sid, "watchedDate" AS at
					FROM "TrackedEpisode"
					WHERE "userDid" IN (${dids}) AND status = 'watched' AND ${publicWatchOwnerSql(Prisma.sql`"TrackedEpisode"."userDid"`)}
				UNION ALL
				SELECT "userDid" AS uid, "mediaId" AS sid, "updatedAt" AS at
					FROM "Rating"
					WHERE "userDid" IN (${dids}) AND "mediaType" = 'show'
						AND rating >= ${HIGH_RATING}
			) e
			JOIN "Show" s ON s."showId" = e.sid
			WHERE e.sid NOT IN (SELECT "showId" FROM "TrackedEpisode" WHERE "userDid" = ${viewerDid})
				AND e.sid NOT IN (SELECT "mediaId" FROM "Rating" WHERE "userDid" = ${viewerDid} AND "mediaType" = 'show')
				AND e.sid NOT IN (
					SELECT li."mediaId" FROM "ListItem" li
					JOIN "List" l ON l.id = li."listId"
					WHERE l."userDid" = ${viewerDid} AND li."mediaType" = 'show'
				)
			GROUP BY s."showId", s.title, s."posterPath", s."backdropPath", s."firstAirYear"
			ORDER BY COUNT(DISTINCT e.uid) DESC, MAX(e.at) DESC NULLS LAST
			LIMIT ${SECTION_LIMIT}
		`);

		// Both rows are already follower-ranked; interleave and cap.
		const results = [...movieRows, ...showRows]
			.slice(0, SECTION_LIMIT)
			.map(mapFromFollowsRow);
		return { items: results };
	}

	/**
	 * One row per the viewer's few most-recent distinct watched titles, each
	 * filled with TMDB recommendations for that seed, excluding anything the
	 * viewer has already tracked.
	 */
	async becauseYouWatched(
		viewerDid: string,
	): Promise<{ rows: BecauseYouWatchedRowDto[] }> {
		const [recentMovies, recentEpisodes, trackedMovies, trackedShows] =
			await Promise.all([
				this.prisma.trackedMovie.findMany({
					where: { userDid: viewerDid, status: "watched" },
					orderBy: [
						{ watchedDate: { sort: "desc", nulls: "last" } },
						{ createdAt: "desc" },
					],
					take: 10,
					select: {
						movieId: true,
						watchedDate: true,
						createdAt: true,
						movie: { select: { title: true } },
					},
				}),
				this.prisma.trackedEpisode.findMany({
					where: { userDid: viewerDid, status: "watched" },
					orderBy: [
						{ watchedDate: { sort: "desc", nulls: "last" } },
						{ createdAt: "desc" },
					],
					take: 20,
					select: {
						showId: true,
						watchedDate: true,
						createdAt: true,
						show: { select: { title: true } },
					},
				}),
				this.prisma.trackedMovie.groupBy({
					where: { userDid: viewerDid },
					by: ["movieId"],
				}),
				this.prisma.trackedEpisode.groupBy({
					where: { userDid: viewerDid },
					by: ["showId"],
				}),
			]);

		const trackedMovieIds = new Set(trackedMovies.map((m) => m.movieId));
		const trackedShowIds = new Set(trackedShows.map((e) => e.showId));

		// Build a recency-ordered, de-duplicated seed list across movies + shows.
		const seen = new Set<string>();
		const seeds: { id: string; mediaType: "movie" | "tv"; title: string }[] =
			[];
		const candidates = [
			...recentMovies.map((m) => ({
				id: m.movieId,
				mediaType: "movie" as const,
				title: m.movie?.title ?? "",
				at: m.watchedDate ?? m.createdAt,
			})),
			...recentEpisodes.map((e) => ({
				id: e.showId,
				mediaType: "tv" as const,
				title: e.show?.title ?? "",
				at: e.watchedDate ?? e.createdAt,
			})),
		].sort((a, b) => b.at.getTime() - a.at.getTime());

		for (const c of candidates) {
			const key = `${c.mediaType}:${c.id}`;
			if (seen.has(key) || !c.title) continue;
			seen.add(key);
			seeds.push({ id: c.id, mediaType: c.mediaType, title: c.title });
			if (seeds.length >= SEED_COUNT) break;
		}

		const rows = await Promise.all(
			seeds.map(async (seed) => {
				const recs =
					seed.mediaType === "movie"
						? await this.moviesService.getRecommendations(seed.id)
						: await this.showsService.getRecommendations(seed.id);
				const results = (recs.results as RawTmdbItem[])
					.filter((item) =>
						seed.mediaType === "movie"
							? !trackedMovieIds.has(String(item.id))
							: !trackedShowIds.has(String(item.id)),
					)
					.slice(0, SECTION_LIMIT)
					.map((item) => mapTmdbItem(item, seed.mediaType));
				return {
					seedId: Number(seed.id),
					seedMediaType: seed.mediaType,
					seedTitle: seed.title,
					items: results,
				};
			}),
		);

		// Drop seeds whose recommendation row came back empty after exclusion.
		return { rows: rows.filter((row) => row.items.length > 0) };
	}
}

type TypedTmdbItem = RawTmdbItem & { media_type: "movie" | "tv" };

function validItems(
	items: RawTmdbItem[],
	mediaType: "movie" | "tv",
): TypedTmdbItem[] {
	return dedupeItems(
		items
			.filter(isValidBaseItem)
			.map((item) => ({ ...item, media_type: mediaType })),
	);
}

function isValidMixedItem(item: RawTmdbItem): item is TypedTmdbItem {
	return (
		(item.media_type === "movie" || item.media_type === "tv") &&
		isValidBaseItem(item)
	);
}

function isValidBaseItem(item: RawTmdbItem): boolean {
	return (
		item.id > 0 && Boolean(item.poster_path) && Boolean(item.title ?? item.name)
	);
}

function itemKey(item: TypedTmdbItem): string {
	return `${item.media_type}:${item.id}`;
}

function dedupeItems(
	items: TypedTmdbItem[],
	seen = new Set<string>(),
): TypedTmdbItem[] {
	const results: TypedTmdbItem[] = [];
	for (const item of items) {
		const key = itemKey(item);
		if (seen.has(key)) continue;
		seen.add(key);
		results.push(item);
	}
	return results;
}

function interleaveByMediaType(
	movies: TypedTmdbItem[],
	shows: TypedTmdbItem[],
): TypedTmdbItem[] {
	const results: TypedTmdbItem[] = [];
	let movieIndex = 0;
	let showIndex = 0;
	while (movieIndex < movies.length || showIndex < shows.length) {
		if (movieIndex < movies.length) results.push(movies[movieIndex++]);
		if (showIndex < shows.length) results.push(shows[showIndex++]);
	}
	return results;
}

function mergeOnboardingSources(
	allTime: TypedTmdbItem[],
	current: TypedTmdbItem[],
): TypedTmdbItem[] {
	const allTimeQueue = [...allTime];
	const currentQueue = [...current];
	const sourcePattern = ["all-time", "all-time", "current"] as const;
	const results: TypedTmdbItem[] = [];

	while (allTimeQueue.length > 0 || currentQueue.length > 0) {
		const source = sourcePattern[results.length % sourcePattern.length];
		const preferred = source === "all-time" ? allTimeQueue : currentQueue;
		const fallback = source === "all-time" ? currentQueue : allTimeQueue;
		const expectedType =
			results.at(-1)?.media_type === "movie" ? "tv" : "movie";
		const queue = preferred.length > 0 ? preferred : fallback;
		const matchingIndex = queue.findIndex(
			(item) => item.media_type === expectedType,
		);
		results.push(...queue.splice(matchingIndex >= 0 ? matchingIndex : 0, 1));
	}

	return results;
}

function mapTmdbItem(
	item: RawTmdbItem,
	mediaType: "movie" | "tv",
): UnifiedSearchResultDto {
	return {
		id: item.id,
		media_type: mediaType,
		title: item.title,
		name: item.name,
		poster_path: item.poster_path,
		backdrop_path: item.backdrop_path,
		release_date: item.release_date,
		first_air_date: item.first_air_date,
		overview: item.overview,
		popularity: item.popularity ?? 0,
		vote_average: item.vote_average ?? 0,
		vote_count: item.vote_count ?? 0,
	};
}

function mapFromFollowsRow(row: FromFollowsRow): UnifiedSearchResultDto {
	const isoYear = row.year ? `${row.year}-01-01` : undefined;
	return {
		id: Number(row.id),
		media_type: row.media_type,
		title: row.media_type === "movie" ? row.title : undefined,
		name: row.media_type === "tv" ? row.title : undefined,
		poster_path: row.poster_path ?? undefined,
		backdrop_path: row.backdrop_path ?? undefined,
		release_date: row.media_type === "movie" ? isoYear : undefined,
		first_air_date: row.media_type === "tv" ? isoYear : undefined,
		popularity: 0,
		vote_average: 0,
		vote_count: 0,
	};
}
