import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
	ArrayNotEmpty,
	IsArray,
	IsBoolean,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	MinLength,
} from "class-validator";

export const LIST_SORT_VALUES = ["position", "added", "title", "year"] as const;
export type ListSort = (typeof LIST_SORT_VALUES)[number];

export class CreateListDto {
	@ApiProperty({
		description: "Name of the list",
		minLength: 1,
		maxLength: 100,
	})
	@IsString()
	@MinLength(1)
	@MaxLength(100)
	name: string;

	@ApiPropertyOptional({
		description: "Description of the list",
		maxLength: 500,
	})
	@IsOptional()
	@IsString()
	@MaxLength(500)
	description?: string;
}

export class UpdateListDto {
	@ApiPropertyOptional({
		description: "Name of the list",
		minLength: 1,
		maxLength: 100,
	})
	@IsOptional()
	@IsString()
	@MinLength(1)
	@MaxLength(100)
	name?: string;

	@ApiPropertyOptional({
		description: "Description of the list",
		maxLength: 500,
	})
	@IsOptional()
	@IsString()
	@MaxLength(500)
	description?: string;
}

export class AddToListDto {
	@ApiProperty({
		description: "Media type",
		enum: ["movie", "show", "season", "episode"],
	})
	@IsString()
	mediaType: "movie" | "show" | "season" | "episode";

	@ApiProperty({ description: "TMDB movie ID or show ID" })
	@IsString()
	mediaId: string;

	@ApiPropertyOptional({
		description: "Season number for season/episode items",
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	seasonNumber?: number;

	@ApiPropertyOptional({ description: "Episode number for episode items" })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	episodeNumber?: number;

	@ApiPropertyOptional({ description: "Optional notes about the media" })
	@IsOptional()
	@IsString()
	@MaxLength(1000)
	notes?: string;
	@ApiPropertyOptional({
		description: "Request a retry offer if this add is explicitly rate limited",
	})
	@IsOptional()
	@IsBoolean()
	offerRetry?: boolean;
}

export class ListAddRetryIntentDto extends AddToListDto {
	@ApiProperty({
		description: "Token for the original rate-limited add",
		format: "uuid",
	})
	@IsUUID()
	token: string;
}

export class ListAddRetryAcceptedDto {
	@ApiProperty({
		description: "Earliest retry time; not a save confirmation",
		format: "date-time",
	})
	notBefore: string;
}

export class PendingListAddDto {
	@ApiProperty({ description: "Stable List slug for this pending add" })
	slug: string;

	@ApiProperty({ enum: ["movie", "show"] })
	mediaType: "movie" | "show";

	@ApiProperty()
	mediaId: string;

	@ApiProperty({ format: "uuid", description: "Cancels this generation only" })
	token: string;

	@ApiProperty({ enum: ["queued", "running", "unconfirmed"] })
	status: "queued" | "running" | "unconfirmed";

	@ApiProperty({ format: "date-time" })
	notBefore: string;
}

export class UpdateListItemNoteDto {
	@ApiProperty({
		description: "List item note. Send an empty string to clear it.",
		maxLength: 1000,
	})
	@IsString()
	@MaxLength(1000)
	notes: string;
}

export class GetListQueryDto {
	@ApiPropertyOptional({
		description: "Page number to return",
		default: 1,
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	page?: number;

	@ApiPropertyOptional({
		description: "Number of items to return per page",
		default: 20,
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(50)
	pageSize?: number;

	@ApiPropertyOptional({
		description:
			"Sort order for items. `position` (default) is insertion/manual order, `added` is newest-first by creation, `title` is A-Z, `year` is oldest-first by release year.",
		enum: LIST_SORT_VALUES,
		default: "position",
	})
	@IsOptional()
	@IsIn(LIST_SORT_VALUES)
	sort?: ListSort;
}

export class ReorderListItemsDto {
	@ApiProperty({
		description:
			"Full ordered list of list-item ids. Must contain every item in the list exactly once; items are reassigned position 0..n-1 in this order.",
		type: [String],
	})
	@IsArray()
	@ArrayNotEmpty()
	@IsString({ each: true })
	ids: string[];

	@ApiPropertyOptional({
		description:
			"`orderVersion` of the List response this order was based on. When the List has changed since, the request fails with 409 and code LIST_ORDER_CHANGED, and nothing is saved. Without it the order is saved unchecked, as older clients do.",
	})
	@IsOptional()
	@IsString()
	orderVersion?: string;
}

export class RemoveFromListDto {
	@ApiProperty({
		description: "Media type",
		enum: ["movie", "show", "season", "episode"],
	})
	@IsString()
	mediaType: "movie" | "show" | "season" | "episode";

	@ApiProperty({ description: "TMDB movie ID or show ID" })
	@IsString()
	mediaId: string;

	@ApiPropertyOptional({
		description: "Season number for season/episode items",
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	seasonNumber?: number;

	@ApiPropertyOptional({ description: "Episode number for episode items" })
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	episodeNumber?: number;
}

export class MediaInListDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	rkey: string;

	@ApiProperty({ enum: ["movie", "show", "season", "episode"] })
	mediaType: "movie" | "show" | "season" | "episode";

	@ApiProperty({ description: "TMDB movie ID or show ID" })
	mediaId: string;

	@ApiPropertyOptional({
		description: "Season number for season/episode show items",
	})
	seasonNumber?: number;

	@ApiPropertyOptional({ description: "Episode number for episode show items" })
	episodeNumber?: number;

	@ApiPropertyOptional({ description: "Episode name for episode show items" })
	episodeName?: string;

	@ApiPropertyOptional()
	notes?: string;

	@ApiProperty()
	position: number;

	@ApiProperty({
		description:
			"Whether the requesting viewer has watched this item (viewer-relative; false when unauthenticated)",
	})
	watched: boolean;

	@ApiProperty({
		description:
			"Number of matching Watches logged by the requesting viewer (viewer-relative; 0 when unauthenticated). Always 0 for show and season entries: only movies and episodes are Watched, so those have no count of their own even when `watched` is true.",
	})
	watchCount: number;

	@ApiProperty()
	createdAt: string;

	@ApiProperty()
	media: {
		mediaType: "movie" | "show" | "season" | "episode";
		mediaId: string;
		movieId?: string;
		showId?: string;
		seasonNumber?: number;
		episodeNumber?: number;
		episodeName?: string;
		title: string;
		posterPath?: string;
		backdropPath?: string;
		releaseYear?: number;
		releaseDate?: string;
		overview?: string;
		colors?: {
			primary?: string;
			secondary?: string;
			accent?: string;
			muted?: string;
		};
	};
}

export class ListDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	rkey: string;

	@ApiProperty()
	uri: string;

	@ApiProperty()
	userDid: string;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	description?: string;

	@ApiProperty()
	slug: string;

	@ApiProperty()
	isDefault: boolean;

	@ApiProperty()
	createdAt: string;

	@ApiProperty()
	updatedAt: string;

	@ApiPropertyOptional({ type: MediaInListDto, isArray: true })
	items?: MediaInListDto[];
}

export class ListSummaryDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	rkey: string;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	description?: string;

	@ApiProperty()
	slug: string;

	@ApiProperty()
	isDefault: boolean;

	@ApiProperty()
	itemCount: number;

	@ApiPropertyOptional({
		description:
			"TMDB poster path of the list's first item in manual (`position`) order, used as the list's cover. Absent for an empty list, or when that item has no poster.",
	})
	coverPosterPath?: string;

	@ApiProperty()
	createdAt: string;

	@ApiProperty()
	updatedAt: string;
}

export class ListWithItemsDto {
	@ApiProperty()
	id: string;

	@ApiProperty()
	rkey: string;

	@ApiProperty()
	uri: string;

	@ApiProperty()
	userDid: string;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	description?: string;

	@ApiProperty()
	slug: string;

	@ApiProperty()
	isDefault: boolean;

	@ApiProperty()
	createdAt: string;

	@ApiProperty()
	updatedAt: string;

	@ApiProperty({ type: [MediaInListDto] })
	items: MediaInListDto[];

	@ApiPropertyOptional({
		description:
			"Opaque version of the items and their order. Only present when the response holds the whole List in `position` order; send it back when reordering.",
	})
	orderVersion?: string;

	@ApiProperty({ description: "Total count of items" })
	total: number;

	@ApiProperty({
		description:
			"Number of items in the whole list the requesting viewer has watched (0 when unauthenticated)",
	})
	watchedCount: number;

	@ApiProperty({
		description: "Current page number after server-side clamping",
	})
	page: number;

	@ApiProperty({ description: "Number of items returned per page" })
	pageSize: number;

	@ApiProperty({ description: "Total number of available pages" })
	totalPages: number;

	@ApiProperty({ description: "Whether a previous page exists" })
	hasPreviousPage: boolean;

	@ApiProperty({ description: "Whether a next page exists" })
	hasNextPage: boolean;
}

/** One item in the signed-in user's lists, and every list that holds it. */
export class ListMembershipDto {
	@ApiProperty({ enum: ["movie", "show", "season", "episode"] })
	mediaType: "movie" | "show" | "season" | "episode";

	@ApiProperty({ description: "TMDB movie ID or show ID" })
	mediaId: string;

	@ApiProperty({ description: "0 unless the item is a season or episode" })
	seasonNumber: number;

	@ApiProperty({ description: "0 unless the item is an episode" })
	episodeNumber: number;

	@ApiProperty({ type: [String] })
	listIds: string[];
}

export class ListsForItemDto {
	@ApiProperty()
	listId: string;

	@ApiProperty()
	listName: string;

	@ApiProperty()
	listSlug: string;

	@ApiProperty()
	isDefault: boolean;

	@ApiProperty()
	isInList: boolean;
}
