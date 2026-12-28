import { MovieWatchSuggestionResponseDto } from "./dto/movie-suggestion.dto";
import { WatchWriteInterceptor } from "../privacy/watch-operation";
import { UseInterceptors } from "@nestjs/common";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { WatchReadGuard } from "../privacy/watch-access";
import { UpdateWatchDateDto } from "../common/update-watch-date.dto";
import {
	Body,
	ForbiddenException,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	HttpStatus,
	Logger,
	Param,
	Patch,
	Post,
	Query,
	Req,
	UseGuards,
} from "@nestjs/common";
import {
	ApiBody,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiResponse,
	ApiTags,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { PUBLIC_CATALOGUE_CACHE_CONTROL } from "../common/cache-control";
import { fromTmdbPage, parsePage } from "../common/pagination";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import {
	DiscoverMoviesDto,
	FullCreditsDto,
	MarkWatchedDto,
	MovieDto,
	SearchResultsDto,
	TMDBMovieDetailDto,
	MovieWatchCountDto,
	TrackedMovieDto,
	UserMovieDto,
	WatchHistoryItemDto,
	WatchProvidersResponseDto,
} from "./dto/movie.dto";
import type { ATSession } from "./movies.service";
import { MoviesService } from "./movies.service";

@ApiTags("movies")
@Controller("movies")
export class MoviesController {
	private readonly logger = new Logger(MoviesController.name);

	constructor(private readonly moviesService: MoviesService) {}

	@Get("search")
	@ApiOperation({ summary: "Search movies from TMDB" })
	@ApiQuery({ name: "query", required: true, description: "Search term" })
	@ApiQuery({ name: "page", required: false, description: "Page number" })
	@ApiResponse({ status: 200, type: SearchResultsDto })
	async searchMovies(
		@Query("query") query: string,
		@Query("page") page?: string,
	) {
		return fromTmdbPage(
			await this.moviesService.searchMovies(query, parsePage(page)),
		);
	}

	@Get("discover")
	@ApiOperation({ summary: "Discover popular movies from TMDB" })
	@ApiResponse({ status: 200, type: SearchResultsDto })
	async discoverMovies(@Query() discoverDto: DiscoverMoviesDto) {
		return fromTmdbPage(
			await this.moviesService.discoverMovies(
				discoverDto.sortBy,
				discoverDto.page ?? 1,
				discoverDto.year,
				discoverDto.genreId,
			),
		);
	}

	@Get("tmdb/:movieId")
	@Header("Cache-Control", PUBLIC_CATALOGUE_CACHE_CONTROL)
	@ApiOperation({ summary: "Get movie details from TMDB" })
	@ApiResponse({ status: 200, type: TMDBMovieDetailDto })
	async getMovieDetails(@Param("movieId") movieId: string) {
		const details = this.moviesService.getMovieDetails(movieId);
		const [movieData, credits, collection] = await Promise.all([
			details,
			this.moviesService.getMovieCredits(movieId),
			details.then((movie) => this.moviesService.getMovieCollection(movie)),
		]);

		return {
			...movieData,
			credits,
			collection,
		};
	}

	@Get("tmdb/:movieId/credits")
	@Header("Cache-Control", PUBLIC_CATALOGUE_CACHE_CONTROL)
	@ApiOperation({
		summary:
			"Get the full cast and crew for a movie, crew grouped by department",
	})
	@ApiResponse({ status: 200, type: FullCreditsDto })
	async getFullMovieCredits(@Param("movieId") movieId: string) {
		return this.moviesService.getFullMovieCredits(movieId);
	}

	@Get("tmdb/:movieId/watch-providers")
	@Header("Cache-Control", PUBLIC_CATALOGUE_CACHE_CONTROL)
	@ApiOperation({
		summary: "Get watch providers for a movie from TMDB/JustWatch",
	})
	@ApiResponse({ status: 200, type: WatchProvidersResponseDto })
	@ApiQuery({
		name: "country",
		required: false,
		description: "ISO 3166-1 country code (e.g. US, GB)",
	})
	async getWatchProviders(
		@Param("movieId") movieId: string,
		@Query("country") country: string = "US",
	) {
		const data = await this.moviesService.getWatchProviders(movieId);
		if (!data) return { providers: null };
		const countryData = data.results[country] ?? null;
		return {
			providers: countryData,
			availableCountries: Object.keys(data.results),
		};
	}

	@Get("tmdb/:movieId/recommendations")
	@Header("Cache-Control", PUBLIC_CATALOGUE_CACHE_CONTROL)
	@ApiOperation({ summary: "Get TMDB recommendations (similar movies)" })
	@ApiQuery({ name: "page", required: false, description: "Page number" })
	@ApiResponse({ status: 200, type: SearchResultsDto })
	async getRecommendations(
		@Param("movieId") movieId: string,
		@Query("page") page?: string,
	) {
		return fromTmdbPage(
			await this.moviesService.getRecommendations(movieId, parsePage(page)),
		);
	}

	@Get("tmdb/:movieId/watch-suggestion")
	@Header("Cache-Control", PUBLIC_CATALOGUE_CACHE_CONTROL)
	@ApiOperation({ summary: "Get a movie suggestion after a Watch" })
	@ApiResponse({ status: 200, type: MovieWatchSuggestionResponseDto })
	getWatchSuggestion(@Param("movieId") movieId: string) {
		return this.moviesService.getWatchSuggestion(movieId);
	}

	@Get("user/:userDid")
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@UseGuards(OptionalAuthGuard, WatchReadGuard)
	@ApiOperation({ summary: "Get tracked movies for a user" })
	@ApiResponse({ status: 200, type: [UserMovieDto] })
	async getUserMovies(@Param("userDid") userDid: string) {
		const trackedMovies = await this.moviesService.getUserMovies(userDid);
		// Match the shows endpoint: stored null colors serialize as undefined.
		return trackedMovies.map((tracked) => ({
			...tracked,
			movie: {
				...tracked.movie,
				colors: tracked.movie.colors ?? undefined,
			},
		}));
	}

	@Post("watched")
	@UseInterceptors(WatchWriteInterceptor)
	@UseGuards(AuthGuard)
	@ApiOperation({ summary: "Mark a movie as watched" })
	@ApiBody({ type: MarkWatchedDto })
	@ApiResponse({ status: 201, type: TrackedMovieDto })
	@ApiResponse({ status: 401, description: "Not authenticated" })
	async markWatched(
		@Body() body: MarkWatchedDto,
		@Req() req: AuthenticatedRequest,
	) {
		const { movieId, watchedAt } = body;
		const user = req.user;

		// Write to user's PDS
		const { uri, cid, rkey, record } = await this.moviesService.markWatched(
			user.did,
			user.session as ATSession,
			movieId,
			watchedAt,
		);

		// Optimistic update: index in local DB so user sees their changes immediately
		// If this fails, the firehose ingester will catch it later
		try {
			const trackedMovie = await this.moviesService.indexTrackedMovie(
				uri,
				cid,
				rkey,
				user.did,
				movieId,
				record.watchedAt,
			);
			return trackedMovie;
		} catch (err: unknown) {
			this.logger.warn(
				{ err: err instanceof Error ? err.message : String(err) },
				"Failed to optimistically update DB; firehose will catch it",
			);
			// Return a minimal response since PDS write succeeded
			return { uri, cid, rkey, movieId, userDid: user.did };
		}
	}

	@Delete("watched/:movieId")
	@UseInterceptors(WatchWriteInterceptor)
	@UseGuards(AuthGuard)
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ summary: "Unmark a movie as watched" })
	@ApiQuery({
		name: "mode",
		required: false,
		enum: ["latest", "all"],
		description:
			"Remove mode: latest (default) removes most recent watch, all removes all watches",
	})
	@ApiResponse({ status: 204, description: "Movie unmarked as watched" })
	@ApiResponse({ status: 401, description: "Not authenticated" })
	async unmarkWatched(
		@Param("movieId") movieId: string,
		@Query("mode") mode: "latest" | "all" = "latest",
		@Req() req: AuthenticatedRequest,
	) {
		const user = req.user;

		// Delete from user's PDS
		await this.moviesService.unmarkWatched(
			user.did,
			user.session as ATSession,
			movieId,
			mode,
		);
	}

	@Get(":movieId")
	@ApiOperation({ summary: "Get movie from database" })
	@ApiResponse({ status: 200, type: MovieDto })
	async getMovie(@Param("movieId") movieId: string) {
		// Get movie from database
		const movie = await this.moviesService.getMovieByTMDBId(movieId);

		if (!movie) {
			return null;
		}

		// Missing colors are read in the background, for a later request
		const colors = await this.moviesService.ensureMovieHasColors(movieId);

		return {
			...movie,
			colors: colors ?? undefined,
		};
	}

	@Get("user/:userDid/watch-counts")
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@UseGuards(OptionalAuthGuard, WatchReadGuard)
	@ApiOperation({ summary: "Get how many times a user watched each movie" })
	@ApiResponse({ status: 200, type: [MovieWatchCountDto] })
	getUserMovieWatchCounts(@Param("userDid") userDid: string) {
		return this.moviesService.getUserMovieWatchCounts(userDid);
	}

	@Get("user/:userDid/movie/:movieId/history")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiOperation({ summary: "Get watch history for a specific movie" })
	@ApiParam({ name: "userDid", description: "User DID" })
	@ApiParam({ name: "movieId", description: "TMDB movie ID" })
	@ApiResponse({
		status: 200,
		description: "Watch history retrieved successfully",
		type: [WatchHistoryItemDto],
	})
	@ApiResponse({ status: 401, description: "Not authenticated" })
	async getMovieWatchHistory(
		@Param("userDid") userDid: string,
		@Param("movieId") movieId: string,
		@Req() req: AuthenticatedRequest,
	) {
		// Ensure user can only access their own history
		if (req.user.did !== userDid) {
			throw new ForbiddenException(
				"Watch history is only available to its owner",
			);
		}

		const history = await this.moviesService.getMovieWatchHistory(
			userDid,
			movieId,
		);
		return history.map((item) => ({
			id: item.id,
			rkey: item.rkey,
			watchedDate: item.watchedDate?.toISOString(),
		}));
	}

	@Patch("history/:trackedMovieId")
	@UseInterceptors(WatchWriteInterceptor)
	@UseGuards(AuthGuard)
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ summary: "Correct the date of an existing Watch" })
	@ApiBody({ type: UpdateWatchDateDto })
	@ApiResponse({ status: 204, description: "Watch date updated" })
	@ApiResponse({ status: 400, description: "Invalid or future watch date" })
	@ApiResponse({ status: 401, description: "Not authenticated" })
	@ApiResponse({ status: 404, description: "Watch not found" })
	async updateMovieWatchDate(
		@Param("trackedMovieId") id: string,
		@Body() body: UpdateWatchDateDto,
		@Req() req: AuthenticatedRequest,
	) {
		await this.moviesService.updateMovieWatchDate(
			req.user.did,
			req.user.session as ATSession,
			id,
			body.watchedAt,
		);
	}

	@Delete("history/:trackedMovieId")
	@UseInterceptors(WatchWriteInterceptor)
	@UseGuards(AuthGuard)
	@HttpCode(HttpStatus.NO_CONTENT)
	@ApiOperation({ summary: "Delete a specific watch history entry" })
	@ApiParam({ name: "trackedMovieId", description: "Tracked movie entry ID" })
	@ApiResponse({ status: 204, description: "Watch history entry deleted" })
	@ApiResponse({ status: 401, description: "Not authenticated" })
	@ApiResponse({ status: 404, description: "Tracked movie entry not found" })
	async deleteWatchHistoryEntry(
		@Param("trackedMovieId") trackedMovieId: string,
		@Req() req: AuthenticatedRequest,
	) {
		await this.moviesService.removeTrackedMovieById(
			req.user.did,
			req.user.session as ATSession,
			trackedMovieId,
		);
	}
}
