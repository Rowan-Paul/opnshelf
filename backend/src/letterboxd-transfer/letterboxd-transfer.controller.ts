import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	Param,
	Post,
	Put,
	Query,
	Req,
	UploadedFile,
	UseGuards,
	UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
	ApiBearerAuth,
	ApiBody,
	ApiConsumes,
	ApiOperation,
	ApiResponse,
	ApiTags,
} from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import {
	DEFAULT_PAGE_SIZE,
	MAX_PAGE_SIZE,
	clampPage,
	clampPageSize,
} from "../common/pagination";
import { IntegrationMatchCandidateDto } from "../integrations/integration.dto";
import {
	LetterboxdTransferDto,
	LetterboxdTransferIssuesDto,
	LetterboxdTransferIssuesQueryDto,
	LetterboxdTransferMatchDto,
	LetterboxdTransferMatchesQueryDto,
	LetterboxdTransferConfirmDto,
	LetterboxdTransferQueryDto,
	LetterboxdTransferRatingChoiceDto,
} from "./letterboxd-transfer.dto";
import { LetterboxdTransferService } from "./letterboxd-transfer.service";

/** Letterboxd exports are a few megabytes even for long-standing accounts. */
const EXPORT_LIMITS = { fileSize: 25 * 1024 * 1024, files: 1 };

/** The one-time transfer from a Letterboxd account export (ADR 0056). */
@ApiTags("letterboxd-transfer")
@ApiBearerAuth()
@Controller("letterboxd-transfer")
@UseGuards(AuthGuard)
export class LetterboxdTransferController {
	constructor(private readonly transfers: LetterboxdTransferService) {}

	@Get()
	@ApiOperation({ summary: "The User's Letterboxd transfer and its preview" })
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	status(
		@Req() req: AuthenticatedRequest,
		@Query() query: LetterboxdTransferQueryDto,
	): Promise<LetterboxdTransferDto> {
		return this.transfers.summary(req.user.did, query.includeDeleted);
	}

	@Post()
	@HttpCode(200)
	@UseInterceptors(FileInterceptor("file", { limits: EXPORT_LIMITS }))
	@ApiConsumes("multipart/form-data")
	@ApiBody({
		schema: {
			type: "object",
			required: ["file"],
			properties: { file: { type: "string", format: "binary" } },
		},
	})
	@ApiOperation({
		summary: "Upload a Letterboxd export ZIP; nothing is written yet",
	})
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	upload(
		@UploadedFile() file: { buffer: Buffer } | undefined,
		@Req() req: AuthenticatedRequest,
	): Promise<LetterboxdTransferDto> {
		if (!file?.buffer?.length)
			throw new BadRequestException("Choose your Letterboxd export ZIP.");
		return this.transfers.upload(req.user.did, new Uint8Array(file.buffer));
	}

	@Delete()
	@HttpCode(204)
	@ApiOperation({
		summary: "Discard the transfer; records already written are kept",
	})
	@ApiResponse({ status: 204 })
	async discard(@Req() req: AuthenticatedRequest): Promise<void> {
		await this.transfers.discard(req.user.did);
	}

	@Get("issues")
	@ApiOperation({
		summary: "Films without a match, conflicting Ratings, or failed rows",
	})
	@ApiResponse({ status: 200, type: LetterboxdTransferIssuesDto })
	issues(
		@Req() req: AuthenticatedRequest,
		@Query() query: LetterboxdTransferIssuesQueryDto,
	): Promise<LetterboxdTransferIssuesDto> {
		return this.transfers.issues(
			req.user.did,
			query.view,
			clampPage(query.page ?? 1),
			clampPageSize(query.pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
		);
	}

	@Get("titles/:titleId/matches")
	@ApiOperation({ summary: "TMDB movies to match a Letterboxd film to" })
	@ApiResponse({ status: 200, type: [IntegrationMatchCandidateDto] })
	matches(
		@Req() req: AuthenticatedRequest,
		@Param("titleId") titleId: string,
		@Query() query: LetterboxdTransferMatchesQueryDto,
	): Promise<IntegrationMatchCandidateDto[]> {
		return this.transfers.matches(req.user.did, titleId, query.query);
	}

	@Put("titles/:titleId")
	@ApiOperation({ summary: "Choose the TMDB movie for a Letterboxd film" })
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	resolve(
		@Req() req: AuthenticatedRequest,
		@Param("titleId") titleId: string,
		@Body() body: LetterboxdTransferMatchDto,
	): Promise<LetterboxdTransferDto> {
		return this.transfers.resolveTitle(req.user.did, titleId, body.movieId);
	}

	@Put("ratings")
	@ApiOperation({
		summary: "Keep the Opnshelf Rating or replace it, for one or all",
	})
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	chooseRating(
		@Req() req: AuthenticatedRequest,
		@Body() body: LetterboxdTransferRatingChoiceDto,
	): Promise<LetterboxdTransferDto> {
		return this.transfers.chooseRating(req.user.did, body.choice, body.itemId);
	}

	@Post("confirm")
	@HttpCode(200)
	@ApiOperation({ summary: "Confirm the choices and start writing records" })
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	confirm(
		@Req() req: AuthenticatedRequest,
		@Body() { transferId, ...options }: LetterboxdTransferConfirmDto,
	): Promise<LetterboxdTransferDto> {
		return this.transfers.confirm(req.user.did, transferId, options);
	}

	@Post("retry")
	@HttpCode(200)
	@ApiOperation({
		summary: "Run failed rows again, and rows whose film is matched now",
	})
	@ApiResponse({ status: 200, type: LetterboxdTransferDto })
	retry(@Req() req: AuthenticatedRequest): Promise<LetterboxdTransferDto> {
		return this.transfers.retry(req.user.did);
	}
}
