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
	ApiQuery,
	ApiTags,
	ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import {
	GetNoteQueryDto,
	NoteResponseDto,
	PaginatedNotesQueryDto,
	PaginatedNotesResponseDto,
	UpsertNoteDto,
} from "./dto/note.dto";
import { NotesService, type ATSession } from "./notes.service";

/**
 * The database stores 0 for "no season or episode", but season 0 also holds a
 * show's specials. Only the media type tells them apart, and a client that gets
 * no season back edits the note under another title.
 */
function noteCoordinates(note: {
	mediaType: string;
	seasonNumber: number;
	episodeNumber: number;
}) {
	const isEpisode = note.mediaType === "episode";
	return {
		seasonNumber:
			isEpisode || note.mediaType === "season" ? note.seasonNumber : undefined,
		episodeNumber: isEpisode ? note.episodeNumber : undefined,
	};
}

@ApiTags("notes")
@Controller("notes")
@UseFilters(WatchPrivacyPdsFilter)
export class NotesController {
	constructor(private readonly notesService: NotesService) {}

	@Get("user/:userDid")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Get a note for a user and media item" })
	@ApiQuery({
		name: "mediaType",
		required: true,
		description: "Media type (movie, show, season, episode)",
	})
	@ApiQuery({
		name: "mediaId",
		required: true,
		description: "TMDB movie ID or show ID",
	})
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
		description: "Note retrieved",
		type: NoteResponseDto,
	})
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async getNote(
		@Param("userDid") userDid: string,
		@Query() query: GetNoteQueryDto,
		@Req() req: AuthenticatedRequest,
	): Promise<NoteResponseDto | null> {
		if (req.user.did !== userDid) {
			throw new Error("Unauthorized");
		}

		const note = await this.notesService.getNote(
			userDid,
			query.mediaType,
			query.mediaId,
			query.seasonNumber,
			query.episodeNumber,
		);

		if (!note) {
			return null;
		}

		return {
			id: note.id,
			rkey: note.rkey,
			content: note.content,
			mediaType: note.mediaType,
			mediaId: note.mediaId,
			...noteCoordinates(note),
			createdAt: note.createdAt.toISOString(),
			updatedAt: note.updatedAt.toISOString(),
		};
	}

	@Get("user/:userDid/notes")
	@LocalRead()
	@ContentPrivacyCategory("notes")
	@UseGuards(OptionalAuthGuard, ContentPrivacyGuard)
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({ summary: "Get paginated notes for a user" })
	@ApiOkResponse({
		description: "Notes retrieved",
		type: PaginatedNotesResponseDto,
	})
	async getUserNotes(
		@Param("userDid") userDid: string,
		@Query() query: PaginatedNotesQueryDto,
	): Promise<PaginatedNotesResponseDto> {
		const result = await this.notesService.getUserNotes(
			userDid,
			query.page,
			query.pageSize,
		);

		return {
			...result.pagination,
			items: result.items.map((note) => ({
				id: note.id,
				content: note.content,
				mediaType: note.mediaType,
				mediaId: note.mediaId,
				...noteCoordinates(note),
				title: note.title,
				mediaLabel: note.title,
				mediaTitle: note.mediaTitle,
				posterPath: note.posterPath ?? undefined,
				createdAt: note.createdAt.toISOString(),
				updatedAt: note.updatedAt.toISOString(),
			})),
		};
	}

	@Post()
	@ContentPrivacyCategory("notes")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Create or update a note" })
	@ApiOkResponse({
		description: "Note upserted",
		type: NoteResponseDto,
	})
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async upsertNote(
		@Req() req: AuthenticatedRequest,
		@Body() dto: UpsertNoteDto,
	): Promise<NoteResponseDto> {
		const note = await this.notesService.upsertNote(
			req.user.did,
			req.user.session as ATSession,
			dto,
		);

		return {
			id: note.id,
			rkey: note.rkey,
			content: note.content,
			mediaType: note.mediaType,
			mediaId: note.mediaId,
			...noteCoordinates(note),
			createdAt: note.createdAt.toISOString(),
			updatedAt: note.updatedAt.toISOString(),
		};
	}

	@Delete(":noteId")
	@ContentPrivacyCategory("notes")
	@UseInterceptors(ContentPrivacyInterceptor)
	@UseGuards(AuthGuard)
	@ApiBearerAuth()
	@ApiOperation({ summary: "Delete a note" })
	@ApiOkResponse({ description: "Note deleted" })
	@ApiUnauthorizedResponse({ description: "Not authenticated" })
	async deleteNote(
		@Param("noteId") noteId: string,
		@Req() req: AuthenticatedRequest,
	): Promise<{ success: boolean }> {
		await this.notesService.deleteNote(
			req.user.did,
			req.user.session as ATSession,
			noteId,
		);
		return { success: true };
	}
}
