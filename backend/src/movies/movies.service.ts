import { isSocketFailure } from "../common/pds-transport-error";
import { createWatchAgent } from "../privacy/watch-operation";
import { TID } from "@atproto/common";
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { updateWatchDate } from "../common/update-watch-date";
import { isAtprotoRecordMissingError } from "../common/atproto-record-errors";
import { requestContext } from "../common/request-id";
import { withPdsWriteRateLimit } from "../common/pds-request-error";
import {
	$nsid as COLLECTION,
	main as movieSchema,
} from "../lexicons/xyz/opnshelf/movie";
import type { Main as MovieRecord } from "../lexicons/xyz/opnshelf/movie.defs";
import { PrismaService } from "../prisma/prisma.service";
import type {
	TMDBCreditsSummary,
	TMDBFullCredits,
} from "../tmdb/tmdb-credits.util";
import { ColorExtractionService } from "./color-extraction.service";
import {
	MoviesTmdbService,
	type TMDBMovie,
	type TMDBSearchResponse,
	type WatchProvidersResponse,
} from "./movies-tmdb.service";
import { watchDateOrderBy } from "../common/watch-ordering";

export interface ATSession {
	did: string;
}

@Injectable()
export class MoviesService {
	private readonly logger = new Logger(MoviesService.name);

	constructor(
		private prisma: PrismaService,
		private colorExtraction: ColorExtractionService,
		private moviesTmdb: MoviesTmdbService,
	) {}

	async searchMovies(
		query: string,
		page: number = 1,
		year?: number,
	): Promise<TMDBSearchResponse> {
		return this.moviesTmdb.searchMovies(query, page, year);
	}

	async discoverMovies(
		sortBy: string = "popularity.desc",
		page: number = 1,
		year?: number,
		genreId?: number,
	): Promise<TMDBSearchResponse> {
		return this.moviesTmdb.discoverMovies(sortBy, page, year, genreId);
	}

	async getRecommendations(
		movieId: string,
		page: number = 1,
	): Promise<TMDBSearchResponse> {
		return this.moviesTmdb.getRecommendations(movieId, page);
	}

	getWatchSuggestion(movieId: string) {
		return this.moviesTmdb.getWatchSuggestion(movieId);
	}

	getMovieCollection(movie: TMDBMovie) {
		return this.moviesTmdb.getMovieCollection(movie);
	}

	async getMovieDetails(movieId: string): Promise<TMDBMovie> {
		return this.moviesTmdb.getMovieDetails(movieId);
	}

	async getMovieCredits(movieId: string): Promise<TMDBCreditsSummary | null> {
		return this.moviesTmdb.getMovieCredits(movieId);
	}

	async getFullMovieCredits(movieId: string): Promise<TMDBFullCredits | null> {
		return this.moviesTmdb.getFullMovieCredits(movieId);
	}

	async getWatchProviders(
		movieId: string,
	): Promise<WatchProvidersResponse | null> {
		return this.moviesTmdb.getWatchProviders(movieId);
	}

	/**
	 * Watch counts per movie, for poster cards that only need "watched, and how
	 * often". `getUserMovies` answers that too, but with every movie's full
	 * details: half a megabyte for a long watch history, on every signed-in page.
	 */
	async getUserMovieWatchCounts(userDid: string) {
		const groups = await this.prisma.trackedMovie.groupBy({
			by: ["movieId"],
			where: { userDid },
			_count: { _all: true },
		});
		return groups.map((group) => ({
			movieId: group.movieId,
			watchCount: group._count._all,
		}));
	}

	async getUserMovies(userDid: string) {
		// Get all tracked movies with their watch counts
		const trackedMovies = await this.prisma.trackedMovie.findMany({
			where: { userDid },
			include: { movie: true },
			orderBy: watchDateOrderBy(),
		});

		// Group by movieId and take the latest watch for each movie
		const movieMap = new Map<
			string,
			(typeof trackedMovies)[0] & { watchCount: number }
		>();

		for (const tracked of trackedMovies) {
			const existing = movieMap.get(tracked.movieId);
			if (!existing) {
				movieMap.set(tracked.movieId, { ...tracked, watchCount: 1 });
			} else {
				existing.watchCount += 1;
			}
		}

		return Array.from(movieMap.values());
	}

	async getMovieWatchHistory(userDid: string, movieId: string) {
		return this.prisma.trackedMovie.findMany({
			where: { userDid, movieId },
			orderBy: watchDateOrderBy(),
		});
	}

	async getMovieByTMDBId(movieId: string) {
		return this.prisma.movie.findUnique({
			where: { movieId },
		});
	}

	async upsertMovie(movieData: TMDBMovie) {
		// Extract colors from poster if available
		const colors = await this.colorExtraction.extractColorsFromPoster(
			movieData.poster_path ?? null,
		);

		return this.prisma.movie.upsert({
			where: { movieId: movieData.id.toString() },
			create: {
				movieId: movieData.id.toString(),
				title: movieData.title,
				posterPath: movieData.poster_path ?? null,
				backdropPath: movieData.backdrop_path ?? null,
				releaseYear: movieData.release_date
					? new Date(movieData.release_date).getFullYear()
					: null,
				releaseDate: movieData.release_date
					? new Date(movieData.release_date)
					: null,
				overview: movieData.overview ?? null,
				colors: colors ?? undefined,
			},
			update: {
				title: movieData.title,
				posterPath: movieData.poster_path ?? null,
				backdropPath: movieData.backdrop_path ?? null,
				releaseYear: movieData.release_date
					? new Date(movieData.release_date).getFullYear()
					: null,
				releaseDate: movieData.release_date
					? new Date(movieData.release_date)
					: null,
				overview: movieData.overview ?? null,
				// Keep palette in sync with current extraction algorithm.
				colors: colors ?? undefined,
			},
		});
	}

	async ensureMovieHasColors(movieId: string): Promise<{
		primary?: string;
		secondary?: string;
		accent?: string;
		muted?: string;
	} | null> {
		const movie = await this.prisma.movie.findUnique({
			where: { movieId },
			select: {
				posterPath: true,
				colors: true,
			},
		});

		if (!movie) {
			return null;
		}

		// If colors already exist, return them
		const existingColors = movie.colors as {
			primary?: string;
			secondary?: string;
			accent?: string;
			muted?: string;
		} | null;
		if (existingColors?.primary) {
			return existingColors;
		}

		// Extract colors if missing
		const colors = await this.colorExtraction.extractColorsFromPoster(
			movie.posterPath,
		);

		if (!colors) {
			return existingColors ?? null;
		}

		// Update the movie with extracted colors
		await this.prisma.movie.update({
			where: { movieId },
			data: {
				colors: colors,
			},
		});

		return colors;
	}

	/**
	 * Mark a movie as watched by creating an AT Protocol record in the user's PDS.
	 * Database indexing happens via the firehose ingester or optimistic update in controller.
	 */
	/**
	 * Build a Watch record for the PDS.
	 *
	 * When `deterministicRkey` is provided (history import), the same logical
	 * watch always maps to the same rkey and is recognized on recovery rather
	 * than duplicated. Interactive single watches
	 * omit it and get a fresh chronological TID.
	 */
	buildMovieWatchRecord(
		movieId: string,
		customWatchedAt?: string | null,
		deterministicRkey?: string,
	) {
		const rkey = deterministicRkey ?? TID.nextStr();
		const now = new Date().toISOString();
		const watchedAt =
			customWatchedAt === undefined
				? now
				: customWatchedAt === null
					? undefined
					: new Date(customWatchedAt).toISOString();
		const record: MovieRecord = movieSchema.build({
			movieId,
			source: "tmdb",
			...(watchedAt === undefined ? {} : { watchedAt }),
			createdAt: now,
		});
		return { rkey, record, collection: COLLECTION };
	}

	async markWatched(
		_userDid: string,
		session: ATSession,
		movieId: string,
		customWatchedAt?: string | null,
	) {
		// Generate unique TID for rkey (chronological sortable, collision-resistant)
		const rkey = TID.nextStr();
		const watchedAt =
			customWatchedAt === undefined
				? new Date().toISOString()
				: customWatchedAt === null
					? undefined
					: new Date(customWatchedAt).toISOString();
		const now = new Date().toISOString();

		// Build the AT Protocol record using the generated schema builder
		const record: MovieRecord = movieSchema.build({
			movieId,
			source: "tmdb",
			...(watchedAt === undefined ? {} : { watchedAt }),
			createdAt: now,
		});

		// Create agent from session and write record to user's PDS
		const agent = createWatchAgent(session);
		const response = await withPdsWriteRateLimit(() =>
			agent.com.atproto.repo.putRecord({
				repo: session.did,
				collection: COLLECTION,
				rkey,
				record,
				validate: false, // PDS may not have xyz.opnshelf.movie lexicon
			}),
		).catch((error: unknown) => {
			if (isSocketFailure(error)) {
				this.logger.warn(
					JSON.stringify({
						event: "watch_write.pds_failure",
						operation: "movie.mark_watched",
						requestId: requestContext.getStore()?.requestId ?? null,
						failure: "socket_disconnected",
						outcome: "unconfirmed",
					}),
				);
			}
			throw error;
		});

		// Return the record info for optimistic updates
		return {
			uri: response.data.uri,
			cid: response.data.cid,
			rkey,
			record,
		};
	}

	/**
	 * Unmark a movie as watched by deleting AT Protocol record(s) from the user's PDS.
	 * Local cleanup follows each confirmed or idempotent PDS deletion. The
	 * firehose remains the fallback if that best-effort cleanup fails.
	 * @param mode - 'latest' removes most recent watch, 'all' removes all watches
	 */
	async unmarkWatched(
		userDid: string,
		session: ATSession,
		movieId: string,
		mode: "latest" | "all" = "latest",
	) {
		const agent = createWatchAgent(session);

		if (mode === "all") {
			// Get all tracked movies for this user and movie
			const trackedMovies = await this.prisma.trackedMovie.findMany({
				where: { userDid, movieId },
				orderBy: watchDateOrderBy(),
			});

			let firstFailure: unknown;
			for (const tracked of trackedMovies) {
				try {
					await agent.com.atproto.repo.deleteRecord({
						repo: session.did,
						collection: COLLECTION,
						rkey: tracked.rkey,
					});
				} catch (error) {
					if (!isAtprotoRecordMissingError(error)) {
						firstFailure ??= error;
						continue;
					}
				}

				await this.removeTrackedMovieAfterPdsDelete(userDid, tracked.rkey);
			}

			if (firstFailure) throw firstFailure;

			return { movieId, mode, deletedCount: trackedMovies.length };
		} else {
			// Get the most recent watch
			const latestWatch = await this.prisma.trackedMovie.findFirst({
				where: { userDid, movieId },
				orderBy: watchDateOrderBy(),
			});

			if (!latestWatch) {
				return { movieId, mode };
			}

			// Delete from PDS
			try {
				await agent.com.atproto.repo.deleteRecord({
					repo: session.did,
					collection: COLLECTION,
					rkey: latestWatch.rkey,
				});
			} catch (error) {
				if (!isAtprotoRecordMissingError(error)) throw error;
			}

			await this.removeTrackedMovieAfterPdsDelete(userDid, latestWatch.rkey);

			this.logger.log(
				`Deleted AT record for movie ${movieId} with rkey ${latestWatch.rkey}`,
			);
			return { movieId, mode, rkey: latestWatch.rkey };
		}
	}

	async updateMovieWatchDate(
		userDid: string,
		session: ATSession,
		id: string,
		watchedAt: string | null,
	) {
		const tracked = await this.prisma.trackedMovie.findFirst({
			where: { id, userDid },
		});
		if (!tracked) throw new NotFoundException("Watch not found");
		const data = await updateWatchDate(
			session,
			COLLECTION,
			tracked.rkey,
			watchedAt,
		);
		try {
			await this.prisma.trackedMovie.updateMany({
				// Do not let a delayed response replace an index already advanced
				// by another edit or the ingester. The PDS still uses last-write-wins.
				where: { id, userDid, cid: tracked.cid },
				data,
			});
		} catch (error) {
			this.logger.warn(
				{ err: error instanceof Error ? error.message : String(error) },
				"Failed to index Watch correction; firehose will catch it",
			);
		}
	}

	/**
	 * Optimistically index a tracked movie in the database.
	 * Called by controller after successful PDS write for immediate user feedback.
	 */
	async indexTrackedMovie(
		uri: string,
		cid: string,
		rkey: string,
		userDid: string,
		movieId: string,
		watchedAt: string | undefined,
		preserveExisting = false,
	) {
		const normalizedMovieId = await this.refreshMovieForIndexing(movieId);

		// Match the ingester's owner-qualified identity. Import recovery fills
		// missing rows but must leave any already-indexed corrections intact.
		return this.prisma.trackedMovie.upsert({
			where: { userDid_rkey: { userDid, rkey } },
			create: {
				uri,
				rkey,
				cid,
				userDid,
				movieId: normalizedMovieId,
				watchedDate: watchedAt ? new Date(watchedAt) : null,
				status: "watched",
			},
			update: preserveExisting
				? {}
				: {
						uri,
						cid,
						// Sync can correct the title of an existing Watch in place.
						movieId: normalizedMovieId,
						watchedDate: watchedAt ? new Date(watchedAt) : null,
						status: "watched",
					},
			include: { movie: true },
		});
	}

	/**
	 * Refresh the film a Watch points to and return its ID. The Watch is already
	 * in the PDS here, so a failed TMDB read must not leave it unindexed when
	 * Opnshelf has the film: the stored row is used as it is.
	 */
	private async refreshMovieForIndexing(movieId: string): Promise<string> {
		let movieData: TMDBMovie;
		try {
			movieData = await this.getMovieDetails(movieId);
		} catch (error) {
			const existing = await this.getMovieByTMDBId(movieId);
			if (!existing) throw error;
			return existing.movieId;
		}

		if (!movieData?.id) {
			throw new Error(
				`Failed to fetch movie details for movieId ${movieId}: invalid response from TMDB`,
			);
		}

		await this.upsertMovie(movieData);
		return movieData.id.toString();
	}

	private async removeTrackedMovieAfterPdsDelete(
		userDid: string,
		rkey: string,
	): Promise<void> {
		try {
			await this.prisma.trackedMovie.deleteMany({ where: { userDid, rkey } });
		} catch (error) {
			this.logger.warn(
				{ err: error instanceof Error ? error.message : String(error) },
				"Failed to optimistically remove tracked movie; firehose will catch it",
			);
		}
	}

	/**
	 * Remove a specific tracked movie by ID.
	 * Called by controller to delete individual watch history entries.
	 */
	async removeTrackedMovieById(
		userDid: string,
		session: ATSession,
		trackedMovieId: string,
	) {
		const trackedMovie = await this.prisma.trackedMovie.findFirst({
			where: {
				id: trackedMovieId,
				userDid,
			},
		});

		// Already gone (double tap, stale list, or the ingester removed it
		// first): the user's intent is met, so succeed without a write.
		if (!trackedMovie) return;

		// Delete the AT Protocol record from user's PDS
		const agent = createWatchAgent(session);
		await agent.com.atproto.repo.deleteRecord({
			repo: userDid,
			collection: COLLECTION,
			rkey: trackedMovie.rkey,
		});

		// Delete from local database. deleteMany, not delete: the ingester may
		// remove the row from the firehose between the PDS delete and this one.
		await this.prisma.trackedMovie.deleteMany({
			where: {
				id: trackedMovieId,
			},
		});

		this.logger.log(
			`Deleted tracked movie ${trackedMovieId} (rkey: ${trackedMovie.rkey})`,
		);
	}
}
