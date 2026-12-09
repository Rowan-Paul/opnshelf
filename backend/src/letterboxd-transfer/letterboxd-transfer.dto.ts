import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
	IsBoolean,
	IsIn,
	IsOptional,
	IsString,
	Matches,
	MaxLength,
} from "class-validator";
import { PageQueryDto, PaginationMetaDto } from "../common/pagination";

const TYPES = ["watches", "ratings", "reviews", "watchlist", "lists"] as const;
const STATUSES = [
	"none",
	"matching",
	"ready",
	"transferring",
	"completed",
] as const;

export class LetterboxdTransferOptionsDto {
	@ApiProperty()
	@IsBoolean()
	watches: boolean;

	@ApiProperty()
	@IsBoolean()
	ratings: boolean;

	@ApiProperty()
	@IsBoolean()
	reviews: boolean;

	@ApiProperty()
	@IsBoolean()
	watchlist: boolean;

	@ApiProperty()
	@IsBoolean()
	lists: boolean;

	@ApiProperty({ description: "Also transfer rows Letterboxd marks deleted" })
	@IsBoolean()
	includeDeleted: boolean;

	@ApiProperty({
		description:
			"Mark every transferred Review as containing spoilers; the export has no spoiler marker",
	})
	@IsBoolean()
	reviewSpoilers: boolean;
}

export class LetterboxdTransferFileDto {
	@ApiProperty()
	name: string;

	@ApiProperty({ description: "Rows read, or rows present when unsupported" })
	rows: number;

	@ApiProperty()
	supported: boolean;

	@ApiPropertyOptional()
	note?: string;
}

export class LetterboxdTransferRecordsDto {
	@ApiProperty({ enum: TYPES })
	type: (typeof TYPES)[number];

	@ApiProperty({ description: "Will be written, or still waiting to be" })
	pending: number;

	@ApiProperty()
	transferred: number;

	@ApiProperty({ description: "Already on Opnshelf; nothing is written" })
	existing: number;

	@ApiProperty({ description: "Differs from an Opnshelf value that is kept" })
	conflict: number;

	@ApiProperty({ description: "The film has no TMDB match yet" })
	unresolved: number;

	@ApiProperty()
	failed: number;

	@ApiProperty({ description: "Not selected, deleted, or covered elsewhere" })
	excluded: number;
}

export class LetterboxdTransferConfirmDto extends LetterboxdTransferOptionsDto {
	@ApiProperty({
		description: "The transfer that was previewed, from its `id`",
	})
	@IsString()
	transferId: string;
}

export class LetterboxdTransferDto {
	@ApiPropertyOptional({ description: "Names the upload being previewed" })
	id?: string;

	@ApiProperty({ enum: STATUSES })
	status: (typeof STATUSES)[number];

	@ApiPropertyOptional()
	createdAt?: string;

	@ApiPropertyOptional()
	completedAt?: string;

	@ApiProperty({ description: "Films looked up so far" })
	matched: number;

	@ApiProperty({ description: "Distinct films in the export" })
	titles: number;

	@ApiProperty()
	unresolvedTitles: number;

	@ApiProperty({ description: "Rows from the export's deleted folder" })
	deleted: number;

	@ApiProperty({ type: [LetterboxdTransferFileDto] })
	files: LetterboxdTransferFileDto[];

	@ApiProperty({ type: [LetterboxdTransferRecordsDto] })
	records: LetterboxdTransferRecordsDto[];

	@ApiPropertyOptional({ type: LetterboxdTransferOptionsDto })
	options?: LetterboxdTransferOptionsDto;

	@ApiPropertyOptional({ description: "Why the transfer is waiting" })
	waiting?: string;

	@ApiPropertyOptional()
	resumesAt?: string;
}

export class LetterboxdTransferQueryDto {
	@ApiPropertyOptional({
		description: "Preview with rows Letterboxd marks deleted included",
	})
	@IsOptional()
	@Transform(({ value }) => value === true || value === "true")
	@IsBoolean()
	includeDeleted?: boolean;
}

export class LetterboxdTransferIssuesQueryDto extends PageQueryDto {
	@ApiProperty({ enum: ["unresolved", "conflicts", "failed"] })
	@IsIn(["unresolved", "conflicts", "failed"])
	view: "unresolved" | "conflicts" | "failed";
}

export class LetterboxdTransferIssueDto {
	@ApiProperty({ description: "A film for `unresolved`, otherwise a row" })
	id: string;

	@ApiProperty()
	name: string;

	@ApiPropertyOptional()
	year?: number;

	@ApiPropertyOptional({ enum: TYPES })
	type?: (typeof TYPES)[number];

	@ApiPropertyOptional()
	reason?: string;

	@ApiPropertyOptional({ minimum: 1, maximum: 10 })
	opnshelfRating?: number;

	@ApiPropertyOptional({ minimum: 1, maximum: 10 })
	letterboxdRating?: number;

	@ApiPropertyOptional({ enum: ["opnshelf", "letterboxd"] })
	choice?: "opnshelf" | "letterboxd";
}

export class LetterboxdTransferIssuesDto extends PaginationMetaDto {
	@ApiProperty({ type: [LetterboxdTransferIssueDto] })
	items: LetterboxdTransferIssueDto[];
}

export class LetterboxdTransferMatchDto {
	@ApiProperty({ description: "TMDB movie ID" })
	@IsString()
	@Matches(/^[1-9]\d*$/)
	movieId: string;
}

export class LetterboxdTransferMatchesQueryDto {
	@ApiPropertyOptional({ description: "Defaults to the Letterboxd film name" })
	@IsOptional()
	@IsString()
	@MaxLength(200)
	query?: string;
}

export class LetterboxdTransferRatingChoiceDto {
	@ApiProperty({ enum: ["opnshelf", "letterboxd"] })
	@IsIn(["opnshelf", "letterboxd"])
	choice: "opnshelf" | "letterboxd";

	@ApiPropertyOptional({ description: "One Rating; omit to choose for all" })
	@IsOptional()
	@IsString()
	itemId?: string;
}
