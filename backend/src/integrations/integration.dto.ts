import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
	IsBoolean,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	Matches,
	MaxLength,
	Min,
} from "class-validator";
import { PageQueryDto, PaginationMetaDto } from "../common/pagination";

export class SyncSettingsDto {
	@ApiProperty({ enum: ["inbound", "outbound", "both"] })
	@IsIn(["inbound", "outbound", "both"])
	direction: "inbound" | "outbound" | "both";
	@ApiProperty() @IsBoolean() watches: boolean;
	@ApiProperty() @IsBoolean() ratings: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	lists?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	watchlist?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	favorites?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	listPublicationConsent?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	notes?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	library?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	reviews?: boolean;
	@ApiPropertyOptional({ default: false })
	@IsOptional()
	@IsBoolean()
	contentPublicationConsent?: boolean;
	@ApiProperty({ enum: ["all", "future"] })
	@IsIn(["all", "future"])
	historyScope: "all" | "future";
	@ApiProperty() @IsBoolean() publicationConsent: boolean;
}
export class SyncActionDto {
	@ApiProperty({ enum: ["pause", "resume", "sync", "disconnect"] })
	@IsIn(["pause", "resume", "sync", "disconnect"])
	action: "pause" | "resume" | "sync" | "disconnect";
}
export class IntegrationCapabilitiesDto {
	@ApiProperty({
		description: "Record types this Integration can sync.",
		isArray: true,
		enum: [
			"watches",
			"ratings",
			"lists",
			"watchlist",
			"favorites",
			"notes",
			"library",
			"reviews",
		],
	})
	records: string[];
	@ApiProperty({ isArray: true, enum: ["inbound", "outbound", "both"] })
	directions: string[];
	@ApiProperty({
		enum: ["oauth", "repository"],
		description:
			"oauth returns a provider URL to open; repository connects in place.",
	})
	connect: string;
}
export class IntegrationConnectDto {
	@ApiProperty({ enum: ["web", "mobile"] })
	@IsIn(["web", "mobile"])
	platform: "web" | "mobile";
	@ApiPropertyOptional({
		enum: ["onboarding"],
		description:
			"Return to Onboarding after authorization instead of Integration management.",
	})
	@IsOptional()
	@IsIn(["onboarding"])
	returnTo?: "onboarding";
}
export class IntegrationConnectResultDto {
	@ApiPropertyOptional({ description: "Provider sign-in page to open." })
	url?: string;
	@ApiPropertyOptional({ description: "Where the provider returns the User." })
	returnUrl?: string;
}
export class SyncStatusDto {
	@ApiPropertyOptional({ enum: ["idle", "queued", "running", "waiting"] })
	syncState?: "idle" | "queued" | "running" | "waiting";
	@ApiPropertyOptional() nextCheckAt?: string;
	@ApiProperty() configured: boolean;
	@ApiProperty({
		enum: ["disconnected", "paused", "preparing", "active", "reconnect"],
	})
	status: string;
	@ApiPropertyOptional() username?: string;
	@ApiProperty({ enum: ["inbound", "outbound", "both"] }) direction: string;
	@ApiProperty() watches: boolean;
	@ApiProperty() ratings: boolean;
	@ApiPropertyOptional() lists?: boolean;
	@ApiPropertyOptional() watchlist?: boolean;
	@ApiPropertyOptional() favorites?: boolean;
	@ApiPropertyOptional() notes?: boolean;
	@ApiPropertyOptional() library?: boolean;
	@ApiPropertyOptional() reviews?: boolean;
	@ApiPropertyOptional() contentPublicationConsent?: boolean;

	@ApiPropertyOptional() listPublicationConsent?: boolean;
	@ApiProperty({ enum: ["all", "future"] }) historyScope: string;
	@ApiProperty() publicationConsent: boolean;
	@ApiPropertyOptional() lastSuccessAt?: string;
	@ApiPropertyOptional() lastError?: string;
	@ApiPropertyOptional({
		description: "The last sync attempt hit a rate limit",
	})
	rateLimited?: boolean;
	@ApiProperty({
		description: "Records still waiting to transfer while sync catches up",
	})
	remaining: number;
	@ApiPropertyOptional({
		description: "Peak size of the backlog that is still catching up",
	})
	catchUpTotal?: number;
	@ApiPropertyOptional({
		description:
			"When processing began for the current catch-up backlog, if known.",
		type: String,
		format: "date-time",
	})
	catchUpStartedAt?: string;
	@ApiPropertyOptional({
		description: "Catch-up progress (0–100) while records remain",
	})
	progress?: number;
	@ApiProperty() needsAttention: number;
	@ApiProperty() ignored: number;
	@ApiPropertyOptional({
		description:
			"Whether Opnshelf may write this provider's records in the User's repository. Omitted when the provider's own sign-in grants it.",
	})
	writeAccess?: boolean;
	@ApiPropertyOptional({ type: IntegrationCapabilitiesDto })
	capabilities?: IntegrationCapabilitiesDto;
}
export class SyncRecordDto {
	@ApiProperty() key: string;
	@ApiProperty() kind: string;
	@ApiProperty() mediaType: string;
	@ApiProperty({ type: String, nullable: true }) mediaId: string | null;
	@ApiProperty() title: string;
	@ApiProperty() season: number;
	@ApiProperty() episode: number;
	@ApiPropertyOptional() coordinatesUnknown?: boolean;
	@ApiProperty({ type: String, description: "Watch date, No date, or Rating" })
	displayValue: string;
	@ApiPropertyOptional({
		description:
			"On a List, watchlist or Favorites: displayValue without its items.",
	})
	summary?: string;
	@ApiPropertyOptional({
		description:
			"On an Opnshelf candidate: identifies the shown version. Send it back as opnshelfVersion with link.",
	})
	version?: string;
}
export class SyncIssuesQueryDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: ["attention", "ignored"] })
	@IsOptional()
	@IsIn(["attention", "ignored"])
	view?: "attention" | "ignored";
	@ApiPropertyOptional({
		enum: ["watchDates", "ratings", "lists", "other"],
		description: "Only the items of this group.",
	})
	@IsOptional()
	@IsIn(["watchDates", "ratings", "lists", "other"])
	group?: "watchDates" | "ratings" | "lists" | "other";
	@ApiPropertyOptional({
		description:
			"Returns the page that holds this item now, or `page` when the item is gone.",
	})
	@IsOptional()
	@IsString()
	@MaxLength(64)
	itemId?: string;
}

export class IntegrationResolveDto {
	@ApiProperty({
		description:
			"remote keeps the provider's version; opnshelf keeps Opnshelf's.",
		enum: [
			"remote",
			"opnshelf",
			"ignore",
			"undo",
			"retry",
			"link",
			"match",
			"separate",
			"acceptMissing",
		],
	})
	@IsIn([
		"remote",
		"opnshelf",
		"ignore",
		"undo",
		"retry",
		"link",
		"match",
		"separate",
		"acceptMissing",
	])
	action:
		| "remote"
		| "opnshelf"
		| "ignore"
		| "undo"
		| "retry"
		| "link"
		| "match"
		| "separate"
		| "acceptMissing";
	@ApiPropertyOptional()
	@IsOptional()
	@IsString()
	@MaxLength(300)
	candidateKey?: string;
	@ApiPropertyOptional({ description: "TMDB movie or show ID" })
	@IsOptional()
	@Matches(/^[1-9]\d{0,9}$/)
	mediaId?: string;
	@ApiPropertyOptional() @IsOptional() @IsBoolean() allRatings?: boolean;
	@ApiPropertyOptional({
		description:
			"With ignore: every item in Needs attention. With undo: every ignored item. With remote or opnshelf: every Watch date conflict.",
	})
	@IsOptional()
	@IsBoolean()
	applyToAll?: boolean;
	@ApiPropertyOptional({
		type: "integer",
		minimum: 1,
		description:
			"With applyToAll or allRatings: how many items the User was told the choice covers. Rejected when it is another number by now.",
	})
	@IsOptional()
	@IsInt()
	@Min(1)
	expectedCount?: number;
	@ApiPropertyOptional({
		description:
			"With remote or opnshelf and applyToAll or allRatings: the selection of the group that was shown. Rejected when other items are in it by now.",
	})
	@IsOptional()
	@IsString()
	@MaxLength(64)
	selection?: string;
	@ApiPropertyOptional({
		description:
			"The User checked the provider and confirmed the unacknowledged creation is missing before choosing a version.",
	})
	@IsOptional()
	@IsBoolean()
	confirmedRemoteMissing?: boolean;
	@ApiPropertyOptional({
		description:
			"With acceptMissing: the issue's listVersion the User reviewed. Rejected when the List has changed since.",
	})
	@IsOptional()
	@IsString()
	@MaxLength(64)
	listVersion?: string;
	@ApiPropertyOptional({
		description:
			"With remote, opnshelf, acceptMissing or link: the opnshelfVersion the User saw, or the version of the chosen Opnshelf candidate. Sync asks again when the item in Opnshelf is no longer that version.",
	})
	@IsOptional()
	@Matches(/^[0-9a-f]{64}$/)
	opnshelfVersion?: string;
	@ApiPropertyOptional({
		description:
			"With remote or opnshelf: the issue's remoteVersion the User saw. Sync asks again when the provider's item is no longer that version.",
	})
	@IsOptional()
	@Matches(/^[0-9a-f]{64}$/)
	remoteVersion?: string;
}
export class IntegrationListNoteDto {
	@ApiProperty() title: string;
	@ApiProperty({ description: "Empty when this side has no note." })
	note: string;
}
export class IntegrationListDetailsDto {
	@ApiPropertyOptional({ description: "Set when the descriptions differ." })
	description?: string;
	@ApiProperty({
		type: [IntegrationListNoteDto],
		description: "Titles in both versions whose notes differ.",
	})
	notes: IntegrationListNoteDto[];
	@ApiProperty({
		type: [String],
		description:
			"Titles in both versions, in this side's order. Empty when the order is the same.",
	})
	order: string[];
}
export class IntegrationListComparisonDto {
	@ApiProperty({ type: [String], description: "Titles only Opnshelf has." })
	onlyOpnshelf: string[];
	@ApiProperty({ type: [String], description: "Titles only the provider has." })
	onlyRemote: string[];
	@ApiProperty({ type: [String] }) inBoth: string[];
	@ApiProperty({
		isArray: true,
		enum: ["name", "description", "notes", "order"],
		description: "What else differs between both versions.",
	})
	changes: ("name" | "description" | "notes" | "order")[];
	@ApiProperty({ type: IntegrationListDetailsDto })
	opnshelf: IntegrationListDetailsDto;
	@ApiProperty({ type: IntegrationListDetailsDto })
	remote: IntegrationListDetailsDto;
	@ApiProperty({
		type: [String],
		description: "Titles that leave Opnshelf when remote is chosen.",
	})
	removedFromOpnshelf: string[];
	@ApiProperty({
		type: [String],
		description: "Titles that leave the provider when opnshelf is chosen.",
	})
	removedFromRemote: string[];
}
export class IntegrationIssueDto {
	@ApiPropertyOptional({ enum: ["verify", "choose", "retry"] })
	recovery?: "verify" | "choose" | "retry";
	@ApiPropertyOptional({ enum: ["unknown", "missing", "present"] })
	remoteState?: "unknown" | "missing" | "present";
	@ApiProperty() id: string;
	@ApiProperty() kind: string;
	@ApiProperty() issue: string;
	@ApiProperty() ignored: boolean;
	@ApiPropertyOptional({ description: "TMDB poster path, when known." })
	posterPath?: string;
	@ApiPropertyOptional({ type: "integer" }) year?: number;
	@ApiPropertyOptional({
		type: IntegrationListComparisonDto,
		description:
			"On a List, watchlist or Favorites that could be read. A side that is missing counts as empty.",
	})
	listComparison?: IntegrationListComparisonDto;
	@ApiPropertyOptional({
		description:
			"How many items the provider counts in this List but does not return. Present when acceptMissing can sync the List without them.",
	})
	missingItems?: number;
	@ApiPropertyOptional({
		description:
			"Identifies the reviewed List. Send it back with acceptMissing.",
	})
	listVersion?: string;
	@ApiPropertyOptional({
		type: [String],
		description:
			"Titles that acceptMissing would remove from the Opnshelf List.",
	})
	removals?: string[];
	@ApiPropertyOptional({
		description:
			"Identifies the shown Opnshelf version. Send it back with a choice.",
	})
	opnshelfVersion?: string;
	@ApiPropertyOptional({
		description:
			"Identifies the shown provider version. Send it back with a choice.",
	})
	remoteVersion?: string;
	@ApiPropertyOptional({ type: SyncRecordDto }) opnshelf?: SyncRecordDto;
	@ApiPropertyOptional({ type: SyncRecordDto }) remote?: SyncRecordDto;
	@ApiProperty({ type: [SyncRecordDto] }) candidates: SyncRecordDto[];
}
export class IntegrationIssueGroupsDto {
	@ApiProperty({
		type: "integer",
		description: "Watch date conflicts one choice can settle together.",
	})
	watchDates: number;
	@ApiProperty({
		type: "integer",
		description: "Rating conflicts one choice can settle together.",
	})
	ratings: number;
	@ApiProperty({
		type: "integer",
		description: "Lists, watchlist and Favorites.",
	})
	lists: number;
	@ApiProperty({ type: "integer" }) other: number;
}
export class IntegrationIssuesDto extends PaginationMetaDto {
	@ApiProperty({
		type: IntegrationIssueGroupsDto,
		description: "How many items the whole view has, whatever the filter.",
	})
	groups: IntegrationIssueGroupsDto;
	@ApiPropertyOptional({
		description:
			"With group watchDates or ratings: identifies the items in it. Send it back with a choice for all of them.",
	})
	selection?: string;
	@ApiProperty({ type: [IntegrationIssueDto] }) items: IntegrationIssueDto[];
}
export class IntegrationMatchCandidateDto {
	@ApiProperty()
	tmdbId: string;

	@ApiProperty({ enum: ["movie", "show"] })
	mediaType: "movie" | "show";

	@ApiProperty()
	title: string;

	@ApiPropertyOptional()
	year?: number;

	@ApiPropertyOptional()
	posterPath?: string;

	@ApiPropertyOptional()
	overview?: string;
}
