import { WatchReadGuard } from "../privacy/watch-access";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { LocalRead } from "../auth/local-read";
import {
	Controller,
	Get,
	Param,
	Query,
	UseGuards,
	Header,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
	ShelfActivitySummaryDto,
	ShelfQueryDto,
	ShelfResponseDto,
	ShelfSyncStatusDto,
} from "./shelf.dto";
import { ShelfService } from "./shelf.service";

@ApiTags("shelf")
@Controller("users/:userDid/shelf")
@UseGuards(OptionalAuthGuard, WatchReadGuard)
export class ShelfController {
	constructor(private readonly shelfService: ShelfService) {}

	@Get()
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({
		summary: "Get paginated shelf items for a user (movies and episodes)",
	})
	@ApiResponse({ status: 200, type: ShelfResponseDto })
	async getUserShelf(
		@Param("userDid") userDid: string,
		@Query() query: ShelfQueryDto,
	): Promise<ShelfResponseDto> {
		const page = query.page ?? 1;
		const pageSize = query.pageSize ?? 20;
		const result = await this.shelfService.getUserShelf(
			userDid,
			page,
			pageSize,
			query.type,
			query.search,
			query.sortOrder,
			query.groupEpisodes,
			query.episodeGroupId,
			query.includeDayCounts === "true",
		);

		// Transform items to DTO format
		const items = result.items.map((item) => {
			if (item.type === "movie") {
				const movieData = item.data as {
					id: string;
					movieId: string;
					title: string;
					posterPath?: string;
					backdropPath?: string;
					releaseYear?: number;
					overview?: string;
					colors?: unknown;
					watchedDate: Date | null;
					watchCount: number;
					dayCount?: number;
					dayKey?: string;
					createdAt: Date;
				};
				return {
					id: movieData.id,
					type: "movie" as const,
					movieId: movieData.movieId,
					title: movieData.title,
					posterPath: movieData.posterPath,
					backdropPath: movieData.backdropPath,
					releaseYear: movieData.releaseYear,
					overview: movieData.overview,
					colors: movieData.colors as
						| {
								primary?: string;
								secondary?: string;
								accent?: string;
								muted?: string;
						  }
						| undefined,
					watchedDate: movieData.watchedDate?.toISOString(),
					watchCount: movieData.watchCount,
					dayCount: movieData.dayCount,
					dayKey: movieData.dayKey,
					createdAt: movieData.createdAt.toISOString(),
				};
			}
			const episodeData = item.data as {
				groupedEpisodes?: number;
				id: string;
				showId: string;
				showTitle: string;
				seasonNumber: number;
				episodeNumber: number;
				episodeTitle?: string;
				posterPath?: string;
				backdropPath?: string;
				stillPath?: string;
				firstAirYear?: number;
				overview?: string;
				colors?: unknown;
				watchedDate: Date | null;
				watchCount: number;
				dayCount?: number;
				dayKey?: string;
				createdAt: Date;
			};
			return {
				id: episodeData.id,
				groupedEpisodes: episodeData.groupedEpisodes,
				type: "episode" as const,
				showId: episodeData.showId,
				showTitle: episodeData.showTitle,
				seasonNumber: episodeData.seasonNumber,
				episodeNumber: episodeData.episodeNumber,
				episodeTitle: episodeData.episodeTitle,
				posterPath: episodeData.posterPath,
				backdropPath: episodeData.backdropPath,
				stillPath: episodeData.stillPath,
				firstAirYear: episodeData.firstAirYear,
				overview: episodeData.overview,
				colors: episodeData.colors as
					| {
							primary?: string;
							secondary?: string;
							accent?: string;
							muted?: string;
					  }
					| undefined,
				watchedDate: episodeData.watchedDate?.toISOString(),
				watchCount: episodeData.watchCount,
				dayCount: episodeData.dayCount,
				dayKey: episodeData.dayKey,
				createdAt: episodeData.createdAt.toISOString(),
			};
		});

		return {
			items,
			total: result.total,
			shelfToday: result.shelfToday,
			page: result.page,
			pageSize: result.pageSize,
			totalPages: result.totalPages,
			hasPreviousPage: result.hasPreviousPage,
			hasNextPage: result.hasNextPage,
		};
	}

	@Get("activity-summary")
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({
		summary: "Get timezone-aware activity summary for a user's dashboard",
	})
	@ApiResponse({ status: 200, type: ShelfActivitySummaryDto })
	async getUserActivitySummary(
		@Param("userDid") userDid: string,
	): Promise<ShelfActivitySummaryDto> {
		return this.shelfService.getUserActivitySummary(userDid);
	}

	@Get("sync-status")
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({
		summary:
			"Whether the user's historical watch records are still backfilling from their PDS",
	})
	@ApiResponse({ status: 200, type: ShelfSyncStatusDto })
	async getSyncStatus(
		@Param("userDid") userDid: string,
	): Promise<ShelfSyncStatusDto> {
		const status = await this.shelfService.getSyncStatus(userDid);
		return {
			isSyncing: status.isSyncing,
			trackedMovieCount: status.trackedMovieCount,
			trackedEpisodeCount: status.trackedEpisodeCount,
			backfillStartedAt: status.backfillStartedAt?.toISOString(),
			lastIngestAt: status.lastIngestAt?.toISOString(),
		};
	}
}
