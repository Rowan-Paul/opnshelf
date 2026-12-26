import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
	ArrayMaxSize,
	IsArray,
	IsBoolean,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	Min,
	ValidateIf,
} from "class-validator";

export class UpdateUserSettingsDto {
	@ApiProperty({
		description: "Time format preference",
		enum: ["12h", "24h"],
		required: false,
	})
	@IsString()
	@IsOptional()
	@IsIn(["12h", "24h"])
	timeFormat?: string;

	@ApiProperty({
		description: "IANA timezone identifier (e.g., America/New_York)",
		required: false,
	})
	@IsString()
	@IsOptional()
	timezone?: string;

	@ApiProperty({
		description:
			"ISO 3166-1 alpha-2 country code for streaming availability (e.g., US, GB)",
		required: false,
	})
	@IsString()
	@IsOptional()
	watchCountry?: string;

	@ApiPropertyOptional({
		description:
			"My Services: TMDB watch-provider ids the user subscribes to. Replaces the whole set; an empty array clears it.",
		type: [Number],
	})
	@IsOptional()
	@IsArray()
	@ArrayMaxSize(100)
	@IsInt({ each: true })
	@Min(1, { each: true })
	streamingServiceIds?: number[];

	@ApiPropertyOptional({
		description:
			"Reader preference: always show spoiler content, suppressing Spoiler Shields",
	})
	@IsOptional()
	@IsBoolean()
	alwaysShowSpoilers?: boolean;

	@ApiPropertyOptional({
		description:
			"Post new check-ins to Bluesky while Cross-posts are connected",
	})
	@IsOptional()
	@IsBoolean()
	blueskyCheckInPosts?: boolean;

	@ApiPropertyOptional({
		description:
			"AT URI of the site.standard.publication that new reviews should point at. Must be one of the user's own publications. Pass null to revert to the opnshelf default.",
		nullable: true,
		type: String,
	})
	@IsString()
	@IsOptional()
	@ValidateIf((_, value) => value !== null)
	reviewsPublicationUri?: string | null;

	@ApiPropertyOptional({
		description:
			"Explicit reader format for blog mirrors. Markdown is the portable default.",
		enum: ["markdown", "leaflet", "offprint", "pckt"],
	})
	@IsString()
	@IsOptional()
	@IsIn(["markdown", "leaflet", "offprint", "pckt"])
	reviewsMirrorFormat?: string;

	@ApiPropertyOptional({
		description:
			"Welcome Tour version the Web App has finished. Send the client's current version on finish or skip, or 0 to replay it.",
		minimum: 0,
	})
	@IsOptional()
	@IsInt()
	@Min(0)
	welcomeTourWebVersion?: number;

	@ApiPropertyOptional({
		description:
			"Welcome Tour version the Mobile App has finished. Send the client's current version on finish or skip, or 0 to replay it.",
		minimum: 0,
	})
	@IsOptional()
	@IsInt()
	@Min(0)
	welcomeTourMobileVersion?: number;
}

export class DeleteUserAccountDto {
	@ApiProperty({
		description:
			"Whether to delete the user's Opnshelf data from their PDS, including watch history, follows, lists, and list items. If false, the data remains on their PDS.",
		default: false,
	})
	@IsBoolean()
	@IsOptional()
	deletePDSData?: boolean;
}

export class AccountDeletionJobDto {
	@ApiProperty()
	id!: string;

	@ApiProperty({
		enum: ["queued", "running", "completed", "failed"],
	})
	status!: string;

	@ApiProperty()
	totalRecords!: number;

	@ApiProperty()
	deletedRecords!: number;

	@ApiPropertyOptional()
	currentStep?: string;

	@ApiPropertyOptional()
	lastError?: string;

	@ApiProperty()
	createdAt!: string;
}

export class UserSettingsDto {
	@ApiProperty({
		description: "Time format preference",
		enum: ["12h", "24h"],
	})
	timeFormat!: string;

	@ApiProperty({
		description: "IANA timezone identifier (e.g., America/New_York)",
	})
	timezone!: string;

	@ApiProperty({
		description:
			"ISO 3166-1 alpha-2 country code for streaming availability (e.g., US, GB)",
	})
	watchCountry!: string;

	@ApiProperty({
		description:
			"My Services: TMDB watch-provider ids the user subscribes to, for their watch country. Empty when never chosen.",
		type: [Number],
	})
	streamingServiceIds!: number[];

	@ApiProperty({
		description:
			"Reader preference: always show spoiler content, suppressing Spoiler Shields",
	})
	alwaysShowSpoilers!: boolean;

	@ApiProperty({
		description:
			"AT URI of the publication new reviews point at, or null for the opnshelf default",
		nullable: true,
		type: String,
	})
	reviewsPublicationUri!: string | null;

	@ApiProperty({
		description: "Cached display name of the chosen reviews publication",
		nullable: true,
		type: String,
	})
	reviewsPublicationName!: string | null;

	@ApiProperty({
		description:
			"Explicit reader format used for blog mirrors; Markdown is the portable default",
		enum: ["markdown", "leaflet", "offprint", "pckt"],
	})
	reviewsMirrorFormat!: string;

	@ApiProperty()
	blogIntegrationEnabled!: boolean;

	@ApiProperty()
	blueskyCrossPostEnabled!: boolean;

	@ApiProperty({
		description:
			"Whether new check-ins are posted to Bluesky, or null when the user has not been asked yet",
		nullable: true,
		type: Boolean,
	})
	blueskyCheckInPosts!: boolean | null;

	@ApiProperty({
		description:
			"Welcome Tour version the Web App has finished; 0 means it has never run",
	})
	welcomeTourWebVersion!: number;

	@ApiProperty({
		description:
			"Welcome Tour version the Mobile App has finished; 0 means it has never run",
	})
	welcomeTourMobileVersion!: number;
}

export class UpdateUserProfileDto {
	@ApiProperty({
		description: "Display name shown in Opnshelf",
		required: false,
	})
	@IsString()
	@IsOptional()
	displayName?: string;

	@ApiProperty({
		description: "Whether to show Bluesky profile link on public profile",
		required: false,
	})
	@IsBoolean()
	@IsOptional()
	showBlueskyOnProfile?: boolean;

	@ApiProperty({
		description: "Whether to show Tangled profile link on public profile",
		required: false,
	})
	@IsBoolean()
	@IsOptional()
	showTangledOnProfile?: boolean;

	@ApiProperty({
		description: "Whether to show the user's Atmochi on public profile",
		required: false,
	})
	@IsBoolean()
	@IsOptional()
	showAtmochiOnProfile?: boolean;
}

export class UserProfileDto {
	@ApiProperty({
		description: "Display name shown in Opnshelf",
		nullable: true,
		type: String,
	})
	displayName!: string | null;

	@ApiProperty({
		description: "Opnshelf profile avatar URL",
		nullable: true,
		type: String,
	})
	avatar!: string | null;

	@ApiProperty({
		description: "Bluesky profile URL",
		nullable: true,
		type: String,
	})
	blueskyProfileUrl!: string | null;

	@ApiProperty({
		description: "Tangled profile URL",
		nullable: true,
		type: String,
	})
	tangledProfileUrl!: string | null;

	@ApiProperty({
		description: "Whether Bluesky link is shown on public profile",
	})
	showBlueskyOnProfile!: boolean;

	@ApiProperty({
		description: "Whether Tangled link is shown on public profile",
	})
	showTangledOnProfile!: boolean;

	@ApiProperty({
		description: "Whether the user's Atmochi is shown on public profile",
	})
	showAtmochiOnProfile!: boolean;
}

export class ProfileActivityDayDto {
	@ApiProperty({
		description: "UTC calendar day in YYYY-MM-DD form",
	})
	date!: string;

	@ApiProperty({
		description: "Number of items watched on this day (rewatches included)",
	})
	count!: number;
}

export class MostWatchedShowDto {
	@ApiProperty({
		description: "TMDB show ID",
	})
	showId!: string;

	@ApiProperty({
		description: "Show title",
	})
	title!: string;

	@ApiProperty({
		description: "TMDB poster path",
		nullable: true,
		type: String,
	})
	posterPath!: string | null;

	@ApiProperty({
		description:
			"Number of logged episode watches for this show in the past 30 days (rewatches included)",
	})
	episodeWatchCount!: number;
}

export class AtmochiDto {
	@ApiProperty({ description: "The pet's name" })
	name!: string;

	@ApiProperty({ description: "The owner's page on atmochi.pet" })
	url!: string;

	@ApiProperty({
		description:
			"The pet as a PNG data URI, or null when it has no usable sprite sheet yet. Always 72×96: 3 columns of walk frames by 4 rows (down, left, right, up) of 24×24 frames. Column 1 stands still.",
		nullable: true,
		type: String,
	})
	spriteSheet!: string | null;
}

export class ProfileAtmochiDto {
	@ApiProperty({
		description: "Null when the user has no Atmochi or does not show it",
		nullable: true,
		type: AtmochiDto,
	})
	atmochi!: AtmochiDto | null;
}

export class PublicUserProfileDto {
	@ApiProperty({ description: "Whether Library is publicly visible" })
	libraryPublic!: boolean;
	@ApiProperty({ description: "Whether Notes are publicly visible" })
	notesPublic!: boolean;
	@ApiProperty({ description: "Whether Watches are publicly visible" })
	watchesPublic!: boolean;
	@ApiProperty({
		description: "Stable DID for the user",
	})
	did!: string;

	@ApiProperty({
		description: "AT Protocol handle",
	})
	handle!: string;

	@ApiProperty({
		description: "Display name shown in Opnshelf",
		nullable: true,
		type: String,
	})
	displayName!: string | null;

	@ApiProperty({
		description: "Opnshelf profile avatar URL",
		nullable: true,
		type: String,
	})
	avatar!: string | null;

	@ApiProperty({
		description: "Bluesky profile URL",
		nullable: true,
		type: String,
	})
	blueskyProfileUrl!: string | null;

	@ApiProperty({
		description: "Tangled profile URL",
		nullable: true,
		type: String,
	})
	tangledProfileUrl!: string | null;

	@ApiProperty({
		description: "Whether Bluesky link is shown on public profile",
	})
	showBlueskyOnProfile!: boolean;

	@ApiProperty({
		description: "Whether Tangled link is shown on public profile",
	})
	showTangledOnProfile!: boolean;

	@ApiProperty({
		description: "Whether the user's Atmochi is shown on public profile",
	})
	showAtmochiOnProfile!: boolean;

	@ApiProperty({
		description: "Public follower count",
	})
	followersCount!: number;

	@ApiProperty({
		description: "Public following count",
	})
	followingCount!: number;

	@ApiProperty({
		description:
			"Daily watch activity for the last 30 days in the watcher’s timezone, oldest first (always 30 entries)",
		type: [ProfileActivityDayDto],
	})
	activityLast30Days!: ProfileActivityDayDto[];

	@ApiProperty({
		description:
			"The show with the most logged episode watches in the past 30 days, or null if none tracked",
		nullable: true,
		type: MostWatchedShowDto,
	})
	mostWatchedShow!: MostWatchedShowDto | null;

	@ApiProperty({
		description:
			"Items watched (movies + episodes) so far this calendar year in the watcher’s timezone",
	})
	watchedThisYear!: number;

	@ApiProperty({
		description:
			"Dated movie and episode Watches this calendar month in the watcher’s timezone, including rewatches",
	})
	watchedThisMonth!: number;

	@ApiProperty({
		description:
			"Consecutive calendar days with a dated movie or episode Watch in the watcher’s timezone, ending today or yesterday",
	})
	watchStreak!: number;

	@ApiProperty({
		description: "Total number of reviews the user has written",
	})
	reviewsCount!: number;
}
