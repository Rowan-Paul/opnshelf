import { UseFilters } from "@nestjs/common";
import { WatchPrivacyPdsFilter } from "../privacy/privacy-pds.filter";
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
	Header,
	HttpCode,
	NotFoundException,
	Param,
	Post,
	Put,
	Query,
	Req,
	UseGuards,
} from "@nestjs/common";
import {
	ApiAcceptedResponse,
	ApiBearerAuth,
	ApiConflictResponse,
	ApiCreatedResponse,
	ApiNotFoundResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiParam,
	ApiQuery,
	ApiTags,
	ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import type { Request } from "express";
import { AuthGuard } from "../auth/auth.guard";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import { ListAddRetryService } from "./list-add-retry.service";
import { ListsService, type ATSession } from "./lists.service";
import {
	AddToListDto,
	ListAddRetryAcceptedDto,
	ListAddRetryIntentDto,
	PendingListAddDto,
	CreateListDto,
	GetListQueryDto,
	ListDto,
	ListMembershipDto,
	ListsForItemDto,
	ListSummaryDto,
	ListWithItemsDto,
	ReorderListItemsDto,
	UpdateListDto,
	UpdateListItemNoteDto,
} from "./dto/list.dto";

@ApiTags("lists")
@Controller("lists")
@UseFilters(WatchPrivacyPdsFilter)
export class ListsController {
	constructor(
		private readonly listsService: ListsService,
		private readonly listRetry: ListAddRetryService,
	) {}

	@Get()
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Get all lists for the authenticated user" })
	@ApiOkResponse({
		description: "List of user's lists",
		type: [ListSummaryDto],
	})
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getUserLists(
		@Req() req: AuthenticatedRequest,
	): Promise<ListSummaryDto[]> {
		return this.listsService.getUserLists(req.user.did);
	}

	@Post()
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Create a new list" })
	@ApiCreatedResponse({ description: "List created", type: ListDto })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async createList(
		@Req() req: AuthenticatedRequest,
		@Body() dto: CreateListDto,
	): Promise<ListDto> {
		return this.listsService.createList(
			req.user.did,
			req.user.session as ATSession,
			dto,
		);
	}

	@Get("user/:userDid")
	@LocalRead()
	@UseGuards(OptionalAuthGuard)
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({ summary: "Get public list summaries for a user" })
	@ApiParam({ name: "userDid", description: "User DID" })
	@ApiOkResponse({
		description: "Public list summaries for the user",
		type: [ListSummaryDto],
	})
	async getPublicUserLists(
		@Param("userDid") userDid: string,
		@Req() req: Request,
	): Promise<ListSummaryDto[]> {
		return (req as AuthenticatedRequest).user?.did === userDid
			? this.listsService.getUserLists(userDid)
			: this.listsService.getPublicUserLists(userDid);
	}

	@Get("user/:userDid/:slug")
	@LocalRead()
	@Header("Cache-Control", "private, no-store")
	@UseGuards(OptionalAuthGuard)
	@ApiOperation({ summary: "Get a public list with its items for a user" })
	@ApiParam({ name: "userDid", description: "User DID" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({
		description: "Public list details with items",
		type: ListWithItemsDto,
	})
	@ApiNotFoundResponse({ description: "List not found" })
	async getPublicUserList(
		@Param("userDid") userDid: string,
		@Param("slug") slug: string,
		@Query() query: GetListQueryDto,
		@Req() req: Request,
	): Promise<ListWithItemsDto> {
		const viewerDid = (req as AuthenticatedRequest).user?.did ?? null;
		const list = await this.listsService.getPublicList(
			userDid,
			slug,
			viewerDid,
			query.page,
			query.pageSize,
			query.sort,
		);
		// The service returns null for "no such list"; the status code is this
		// layer's call, and 404 is what this route already advertises. Answering
		// 200 with a null body made clients dereference nothing.
		if (!list) throw new NotFoundException("List not found");
		return list;
	}

	// Two segments, and declared before `:slug`, so no list slug can shadow it.
	@Get("items/memberships")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({
		summary:
			"Every item in the signed-in user's lists, with the lists that hold it",
	})
	@ApiOkResponse({ type: [ListMembershipDto] })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	getListMemberships(
		@Req() req: AuthenticatedRequest,
	): Promise<ListMembershipDto[]> {
		return this.listsService.getListMemberships(req.user.did);
	}

	@Get(":slug")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Get a specific list with its items" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({
		description: "List details with items",
		type: ListWithItemsDto,
	})
	@ApiNotFoundResponse({ description: "List not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getList(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Query() query: GetListQueryDto,
	): Promise<ListWithItemsDto> {
		const list = await this.listsService.getList(
			req.user.did,
			slug,
			req.user.did,
			query.page,
			query.pageSize,
			query.sort,
		);
		if (!list) throw new NotFoundException("List not found");
		return list;
	}

	@Put(":slug")
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Update a list" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({ description: "List updated", type: ListDto })
	@ApiNotFoundResponse({ description: "List not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async updateList(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Body() dto: UpdateListDto,
	): Promise<ListDto> {
		return this.listsService.updateList(
			req.user.did,
			req.user.session as ATSession,
			slug,
			dto,
		);
	}

	@Delete(":slug")
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Delete a list (not allowed for default lists)" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({ description: "List deleted" })
	@ApiNotFoundResponse({ description: "List not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async deleteList(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
	): Promise<void> {
		return this.listsService.deleteList(
			req.user.did,
			req.user.session as ATSession,
			slug,
		);
	}

	@Post(":slug/items")
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Add an item to a list" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({ description: "Item added to list" })
	@ApiNotFoundResponse({ description: "List or media item not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async addItemToList(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Body() dto: AddToListDto,
	): Promise<{ success: boolean }> {
		await this.listRetry.attempt(
			req.user.did,
			req.user.session as ATSession,
			slug,
			dto,
			dto.offerRetry === true,
		);
		return { success: true };
	}

	@Get("items/retries")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({ summary: "Get pending List adds for the signed-in user" })
	@ApiOkResponse({ type: [PendingListAddDto] })
	listPendingAdds(
		@Req() req: AuthenticatedRequest,
	): Promise<PendingListAddDto[]> {
		return this.listRetry.pending(req.user.did);
	}

	@Post(":slug/items/retry")
	@HttpCode(202)
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Accept a retry offer for a rate-limited List add" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiAcceptedResponse({ type: ListAddRetryAcceptedDto })
	acceptListAddRetry(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Body() dto: ListAddRetryIntentDto,
	): Promise<ListAddRetryAcceptedDto> {
		return this.listRetry.accept(req.user.did, slug, dto, dto.token);
	}

	@Post(":slug/items/retry/cancel")
	@HttpCode(204)
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({
		summary: "Cancel one still-queued List add without deleting a saved item",
	})
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiNoContentResponse()
	async cancelListAddRetry(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Body() dto: ListAddRetryIntentDto,
	): Promise<void> {
		await this.listRetry.cancel(req.user.did, slug, dto, dto.token);
	}

	@Put(":slug/items/order")
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Reorder the items in a list (owner only)" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiOkResponse({ description: "Items reordered" })
	@ApiConflictResponse({
		description: "The List changed since `orderVersion`; nothing was saved",
	})
	@ApiNotFoundResponse({ description: "List not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async reorderListItems(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Body() dto: ReorderListItemsDto,
	): Promise<{ success: boolean }> {
		await this.listsService.reorderListItems(
			req.user.did,
			slug,
			dto.ids,
			dto.orderVersion,
		);
		return { success: true };
	}

	@Put(":slug/items/:itemId/note")
	@HttpCode(204)
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Update a list item's note" })
	@ApiNoContentResponse({ description: "Note saved" })
	@ApiNotFoundResponse({ description: "List or item not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async updateListItemNote(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Param("itemId") itemId: string,
		@Body() dto: UpdateListItemNoteDto,
	): Promise<void> {
		return this.listsService.updateListItemNote(
			req.user.did,
			req.user.session as ATSession,
			slug,
			itemId,
			dto.notes,
		);
	}

	@Delete(":slug/items/:mediaType/:mediaId")
	@ContentPrivacyCategory("lists")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Remove an item from a list" })
	@ApiParam({ name: "slug", description: "List slug identifier" })
	@ApiParam({
		name: "mediaType",
		description: "Media type (movie, show, season, or episode)",
	})
	@ApiParam({ name: "mediaId", description: "TMDB movie ID or show ID" })
	@ApiQuery({
		name: "seasonNumber",
		required: false,
		description: "Season number for season/episode items",
		type: Number,
	})
	@ApiQuery({
		name: "episodeNumber",
		required: false,
		description: "Episode number for episode items",
		type: Number,
	})
	@ApiOkResponse({ description: "Item removed from list" })
	@ApiNotFoundResponse({ description: "List not found" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async removeItemFromList(
		@Req() req: AuthenticatedRequest,
		@Param("slug") slug: string,
		@Param("mediaType") mediaType: "movie" | "show" | "season" | "episode",
		@Param("mediaId") mediaId: string,
		@Query("seasonNumber") seasonNumber?: string,
		@Query("episodeNumber") episodeNumber?: string,
	): Promise<{ success: boolean }> {
		await this.listRetry.remove(
			req.user.did,
			req.user.session as ATSession,
			slug,
			{
				mediaType,
				mediaId,
				seasonNumber: seasonNumber ? Number(seasonNumber) : undefined,
				episodeNumber: episodeNumber ? Number(episodeNumber) : undefined,
			},
		);
		return { success: true };
	}

	@Get("for-item/:mediaType/:mediaId")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Get all lists with membership status for an item" })
	@ApiParam({
		name: "mediaType",
		description: "Media type (movie, show, season, or episode)",
	})
	@ApiParam({ name: "mediaId", description: "TMDB movie ID or show ID" })
	@ApiQuery({
		name: "seasonNumber",
		required: false,
		description: "Season number for season/episode items",
		type: Number,
	})
	@ApiQuery({
		name: "episodeNumber",
		required: false,
		description: "Episode number for episode items",
		type: Number,
	})
	@ApiOkResponse({
		description: "Lists with membership status",
		type: [ListsForItemDto],
	})
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getListsForItem(
		@Req() req: AuthenticatedRequest,
		@Param("mediaType") mediaType: "movie" | "show" | "season" | "episode",
		@Param("mediaId") mediaId: string,
		@Query("seasonNumber") seasonNumber?: string,
		@Query("episodeNumber") episodeNumber?: string,
	): Promise<ListsForItemDto[]> {
		return this.listsService.getListsForItem(
			req.user.did,
			mediaType,
			mediaId,
			seasonNumber ? Number(seasonNumber) : undefined,
			episodeNumber ? Number(episodeNumber) : undefined,
		);
	}
}
