import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
	IsDateString,
	IsInt,
	IsOptional,
	IsString,
	Min,
} from "class-validator";
import { PaginationMetaDto } from "../../common/pagination";
import { IsTimestamp } from "../../common/is-timestamp";

export class MovieColorsDto {
	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	primary?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	secondary?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	accent?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	muted?: string;
}

export class MovieDto {
	@ApiProperty()
	@IsString()
	movieId: string;

	@ApiProperty()
	@IsString()
	title: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	posterPath?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	backdropPath?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsInt()
	releaseYear?: number;

	@ApiPropertyOptional()
	@IsOptional()
	@IsDateString()
	releaseDate?: string;

	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	overview?: string;

	@ApiPropertyOptional({ type: MovieColorsDto })
	@IsOptional()
	colors?: MovieColorsDto;
}

export class TrackedMovieDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	rkey: string;

	@ApiProperty()
	uri: string;

	@ApiProperty()
	cid: string;

	@ApiProperty()
	userDid: string;

	@ApiProperty()
	movieId: string;

	@ApiProperty()
	status: string;

	@ApiPropertyOptional()
	watchedDate?: string;

	@ApiProperty()
	createdAt: string;

	@ApiProperty()
	updatedAt: string;

	@ApiProperty({ type: MovieDto })
	movie: MovieDto;
}

/** A user's movie, collapsed to its latest Watch, with how many Watches it has. */
export class UserMovieDto extends TrackedMovieDto {
	@ApiProperty({ description: "Number of Watches the user logged" })
	watchCount: number;
}

/** How many Watches a user logged of one movie. */
export class MovieWatchCountDto {
	@ApiProperty()
	movieId: string;

	@ApiProperty()
	watchCount: number;
}

export class SearchMoviesDto {
	@ApiProperty()
	@IsString()
	query: string;
}

export class DiscoverMoviesDto {
	@ApiPropertyOptional({ description: "Filter by TMDB genre ID", minimum: 1 })
	@IsOptional()
	@IsInt()
	@Min(1)
	@Type(() => Number)
	genreId?: number;

	@ApiPropertyOptional({
		description: "Sort order for results",
		enum: [
			"popularity.desc",
			"popularity.asc",
			"release_date.desc",
			"release_date.asc",
			"vote_average.desc",
			"vote_average.asc",
		],
		default: "popularity.desc",
	})
	@IsOptional()
	@IsString()
	sortBy?: string;

	@ApiPropertyOptional({
		description: "Filter by release year",
	})
	@IsOptional()
	@IsInt()
	@Type(() => Number)
	year?: number;

	@ApiPropertyOptional({
		description: "Page number",
		default: 1,
	})
	@IsOptional()
	@IsInt()
	@Type(() => Number)
	page?: number;
}

export class TMDBMovieResultDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	title: string;

	@ApiPropertyOptional()
	poster_path?: string;

	@ApiPropertyOptional()
	backdrop_path?: string;

	@ApiPropertyOptional()
	release_date?: string;

	@ApiPropertyOptional()
	overview?: string;

	@ApiPropertyOptional()
	vote_average?: number;
}

export class WatchProviderDto {
	@ApiProperty()
	logo_path: string;

	@ApiProperty()
	provider_id: number;

	@ApiProperty()
	provider_name: string;

	@ApiProperty()
	display_priority: number;
}

export class WatchProvidersResultDto {
	@ApiPropertyOptional({ type: [WatchProviderDto] })
	flatrate?: WatchProviderDto[];

	@ApiPropertyOptional({ type: [WatchProviderDto] })
	rent?: WatchProviderDto[];

	@ApiPropertyOptional({ type: [WatchProviderDto] })
	buy?: WatchProviderDto[];

	@ApiPropertyOptional({ type: [WatchProviderDto] })
	ads?: WatchProviderDto[];

	@ApiPropertyOptional({ type: [WatchProviderDto] })
	free?: WatchProviderDto[];
}

export class WatchProvidersResponseDto {
	@ApiPropertyOptional({ type: WatchProvidersResultDto })
	providers?: WatchProvidersResultDto;

	@ApiPropertyOptional({ type: [String] })
	availableCountries?: string[];
}

export class TMDBGenreDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	name: string;
}

export class TMDBCastDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	character?: string;

	@ApiPropertyOptional()
	profile_path?: string;

	@ApiProperty()
	order: number;
}

export class TMDBCrewDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	job?: string;

	@ApiPropertyOptional()
	department?: string;

	@ApiPropertyOptional()
	profile_path?: string;
}

export class TMDBNetworkDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	logo_path?: string;

	@ApiPropertyOptional()
	origin_country?: string;
}

export class TMDBCreditsDto {
	@ApiProperty({
		type: [TMDBCastDto],
		description:
			"Top-billed cast only; see cast_total and the credits endpoint",
	})
	cast: TMDBCastDto[];

	@ApiProperty({
		type: [TMDBCrewDto],
		description: "Key crew only; see crew_total and the credits endpoint",
	})
	crew: TMDBCrewDto[];

	@ApiProperty({ description: "Cast members TMDB lists in total" })
	cast_total: number;

	@ApiProperty({ description: "Crew credits TMDB lists in total" })
	crew_total: number;
}

export class CrewDepartmentDto {
	@ApiProperty({ description: 'Display label, e.g. "Directing", "Other crew"' })
	department: string;

	@ApiProperty({ type: [TMDBCrewDto] })
	members: TMDBCrewDto[];
}

export class FullCreditsDto {
	@ApiProperty({
		type: [TMDBCastDto],
		description: "Every cast member, by billing",
	})
	cast: TMDBCastDto[];

	@ApiProperty({
		type: [CrewDepartmentDto],
		description: "Every crew credit, by department",
	})
	crew: CrewDepartmentDto[];
}

export class TMDBTrailerDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	key: string;

	@ApiProperty()
	name: string;

	@ApiProperty()
	site: string;

	@ApiProperty()
	type: string;

	@ApiPropertyOptional()
	official?: boolean;

	@ApiPropertyOptional()
	published_at?: string;

	@ApiProperty({ enum: ["movie", "show", "season", "episode"] })
	sourceMediaType: "movie" | "show" | "season" | "episode";
}

export class MovieCollectionMovieDto {
	@ApiProperty()
	id: number;

	@ApiProperty()
	title: string;

	@ApiPropertyOptional()
	poster_path?: string;

	@ApiPropertyOptional()
	release_date?: string;
}

export class MovieCollectionDto {
	@ApiProperty({ description: "TMDB collection ID" })
	id: number;

	@ApiProperty({ example: "Mad Max Collection" })
	name: string;

	@ApiProperty({
		type: [MovieCollectionMovieDto],
		description:
			"Every movie in the collection, this one included, in release order. Movies without a release date come last.",
	})
	movies: MovieCollectionMovieDto[];
}

export class TMDBMovieDetailDto extends TMDBMovieResultDto {
	@ApiPropertyOptional()
	@IsOptional()
	@IsInt()
	runtime?: number;

	@ApiPropertyOptional()
	vote_count?: number;

	@ApiPropertyOptional({ type: [TMDBGenreDto] })
	genres?: TMDBGenreDto[];

	@ApiPropertyOptional({ type: MovieColorsDto })
	@IsOptional()
	colors?: MovieColorsDto;

	@ApiPropertyOptional({ type: TMDBCreditsDto })
	credits?: TMDBCreditsDto;

	@ApiPropertyOptional({ type: TMDBTrailerDto })
	trailer?: TMDBTrailerDto;

	@ApiPropertyOptional({
		type: MovieCollectionDto,
		description:
			"The collection this movie belongs to. Absent when it stands alone.",
	})
	collection?: MovieCollectionDto;
}

export class SearchResultsDto extends PaginationMetaDto {
	@ApiProperty({ type: [TMDBMovieResultDto] })
	items: TMDBMovieResultDto[];
}

export class MarkWatchedDto {
	@ApiProperty({ description: "TMDB movie ID" })
	@IsString()
	movieId: string;

	@ApiPropertyOptional({
		description:
			"Custom watch datetime (ISO 8601). Null creates an undated Watch. If omitted, current time is used.",
		type: String,
		format: "date-time",
		nullable: true,
	})
	@IsOptional()
	@IsTimestamp()
	watchedAt?: string | null;
}

export class WatchHistoryItemDto {
	@ApiProperty()
	id: string;

	@ApiProperty({
		description:
			"Record key of the Watch. A Watch logged by a check-in has the check-in's key.",
	})
	rkey: string;

	@ApiPropertyOptional({ type: String, format: "date-time" })
	watchedDate?: string;
}
