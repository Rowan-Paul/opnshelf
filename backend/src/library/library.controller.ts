import { UseFilters } from "@nestjs/common";
import { WatchPrivacyPdsFilter } from "../privacy/privacy-pds.filter";
import { Header } from "@nestjs/common";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { ContentPrivacyGuard } from "../privacy/content-privacy.guard";
import { UseInterceptors } from "@nestjs/common";
import {
	ContentPrivacyCategory,
	ContentPrivacyInterceptor,
} from "../privacy/content-privacy.interceptor";
import {
	Body,
	Controller,
	Delete,
	Get,
	Param,
	Post,
	Query,
	Req,
	UseGuards,
} from "@nestjs/common";
import {
	ApiBearerAuth,
	ApiOkResponse,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiTags,
	ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import {
	AddToLibraryDto,
	type LibraryFormat,
	LibraryItemDto,
	LibraryOwnershipDto,
} from "./dto/library.dto";
import { LibraryService, type ATSession } from "./library.service";

@ApiTags("library")
@Controller("library")
@UseFilters(WatchPrivacyPdsFilter)
export class LibraryController {
	constructor(private readonly libraryService: LibraryService) {}

	@Get()
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Get the authenticated user's library" })
	@ApiOkResponse({ description: "Owned items", type: [LibraryItemDto] })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getMyLibrary(
		@Req() req: AuthenticatedRequest,
	): Promise<LibraryItemDto[]> {
		return this.libraryService.getUserLibrary(req.user.did);
	}

	@Get("user/:userDid")
	@LocalRead()
	@ContentPrivacyCategory("library")
	@UseGuards(OptionalAuthGuard, ContentPrivacyGuard)
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({ summary: "Get a user's public library" })
	@ApiParam({ name: "userDid", description: "User DID" })
	@ApiOkResponse({ description: "Owned items", type: [LibraryItemDto] })
	async getUserLibrary(
		@Param("userDid") userDid: string,
	): Promise<LibraryItemDto[]> {
		return this.libraryService.getUserLibrary(userDid);
	}

	@Get("for-item/:mediaType/:mediaId")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({
		summary: "Get the formats the user owns an item in (ownership indicator)",
	})
	@ApiParam({
		name: "mediaType",
		description: "movie, show, season, or episode",
	})
	@ApiParam({ name: "mediaId", description: "TMDB movie ID or show ID" })
	@ApiQuery({ name: "seasonNumber", required: false, type: Number })
	@ApiQuery({ name: "episodeNumber", required: false, type: Number })
	@ApiOkResponse({ description: "Owned formats", type: [LibraryOwnershipDto] })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getLibraryForItem(
		@Req() req: AuthenticatedRequest,
		@Param("mediaType") mediaType: "movie" | "show" | "season" | "episode",
		@Param("mediaId") mediaId: string,
		@Query("seasonNumber") seasonNumber?: string,
		@Query("episodeNumber") episodeNumber?: string,
	): Promise<LibraryOwnershipDto[]> {
		return this.libraryService.getLibraryForItem(
			req.user.did,
			mediaType,
			mediaId,
			seasonNumber ? Number(seasonNumber) : undefined,
			episodeNumber ? Number(episodeNumber) : undefined,
		);
	}

	@Post("items")
	@ContentPrivacyCategory("library")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Add an owned item to the library" })
	@ApiOkResponse({ description: "Item added", type: LibraryItemDto })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async addToLibrary(
		@Req() req: AuthenticatedRequest,
		@Body() dto: AddToLibraryDto,
	): Promise<LibraryItemDto> {
		return this.libraryService.addToLibrary(
			req.user.did,
			req.user.session as ATSession,
			dto,
		);
	}

	@Delete("items/:mediaType/:mediaId/:format")
	@ContentPrivacyCategory("library")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({
		summary: "Remove an owned item (by format) from the library",
	})
	@ApiParam({
		name: "mediaType",
		description: "movie, show, season, or episode",
	})
	@ApiParam({ name: "mediaId", description: "TMDB movie ID or show ID" })
	@ApiParam({
		name: "format",
		description: "digital, bluray, bluray4k, or dvd",
	})
	@ApiQuery({ name: "seasonNumber", required: false, type: Number })
	@ApiQuery({ name: "episodeNumber", required: false, type: Number })
	@ApiOkResponse({ description: "Item removed" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async removeFromLibrary(
		@Req() req: AuthenticatedRequest,
		@Param("mediaType") mediaType: "movie" | "show" | "season" | "episode",
		@Param("mediaId") mediaId: string,
		@Param("format") format: LibraryFormat,
		@Query("seasonNumber") seasonNumber?: string,
		@Query("episodeNumber") episodeNumber?: string,
	): Promise<{ success: boolean }> {
		await this.libraryService.removeFromLibrary(
			req.user.did,
			req.user.session as ATSession,
			mediaType,
			mediaId,
			format,
			seasonNumber ? Number(seasonNumber) : undefined,
			episodeNumber ? Number(episodeNumber) : undefined,
		);
		return { success: true };
	}
}
