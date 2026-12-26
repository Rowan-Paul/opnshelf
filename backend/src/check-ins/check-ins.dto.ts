import { ApiProperty } from "@nestjs/swagger";
import {
	IsBoolean,
	IsInt,
	IsOptional,
	IsString,
	Matches,
	Min,
} from "class-validator";

export class StartCheckInDto {
	@ApiProperty()
	@Matches(/^\d+$/)
	mediaId!: string;

	@ApiProperty({ required: false })
	@IsOptional()
	@IsInt()
	@Min(0)
	seasonNumber?: number;

	@ApiProperty({ required: false })
	@IsOptional()
	@IsInt()
	@Min(1)
	episodeNumber?: number;

	@ApiProperty({ required: false })
	@IsOptional()
	@IsString()
	replaceId?: string;
}

export class WatchingCheckInDto {
	@ApiProperty() rkey!: string;
	@ApiProperty() userDid!: string;
	@ApiProperty() handle!: string;
	@ApiProperty() mediaId!: string;
	@ApiProperty() title!: string;
	@ApiProperty({ type: Number, nullable: true }) seasonNumber!: number | null;
	@ApiProperty({ type: Number, nullable: true }) episodeNumber!: number | null;
	@ApiProperty() startedAt!: Date;
	@ApiProperty({ type: Date, nullable: true }) endsAt!: Date | null;
	@ApiProperty() finishing!: boolean;
}

export class CheckInsDto {
	@ApiProperty({ type: [WatchingCheckInDto] })
	items!: WatchingCheckInDto[];
}

export class AnswerBlueskyPromptDto {
	@ApiProperty({ description: "Post this and later check-ins to Bluesky" })
	@IsBoolean()
	post!: boolean;
}

export class BlueskyPromptResultDto {
	@ApiProperty({
		description:
			"False when the check-in is gone or another choice was already made",
	})
	saved!: boolean;
}

export const BLUESKY_POSTING = [
	"unavailable",
	"ask",
	"connect",
	"always",
	"never",
] as const;

export class StartedCheckInDto extends WatchingCheckInDto {
	@ApiProperty({
		description:
			"What to do about Bluesky for this check-in: post it, ask the user for their preference first, or nothing. Connect means ask, and connect Cross-posts after a yes. Unavailable means the Shelf is not Public, or Cross-posts cannot or should not be offered.",
		enum: BLUESKY_POSTING,
	})
	blueskyPosting!: (typeof BLUESKY_POSTING)[number];
}
