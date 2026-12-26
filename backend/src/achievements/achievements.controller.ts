import {
	Controller,
	Get,
	HttpCode,
	Param,
	Post,
	Req,
	UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Request } from "express";
import { AuthGuard } from "../auth/auth.guard";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import { AchievementCheckDto, AchievementsDto } from "./achievements.dto";
import { AchievementsService } from "./achievements.service";

@ApiTags("achievements")
@Controller("users")
export class AchievementsController {
	constructor(private readonly achievements: AchievementsService) {}

	@Get(":handle/achievements")
	@LocalRead()
	@UseGuards(OptionalAuthGuard)
	@ApiOperation({ summary: "Get a User's Achievements by handle" })
	@ApiResponse({ status: 200, type: AchievementsDto })
	@ApiResponse({ status: 404, description: "User not found" })
	async getAchievements(
		@Param("handle") handle: string,
		@Req() req: Request,
	): Promise<AchievementsDto> {
		return this.achievements.getByHandle(
			handle,
			(req as AuthenticatedRequest).user?.did,
		);
	}

	@Post("me/achievements/check")
	@HttpCode(200)
	@UseGuards(AuthGuard)
	@ApiOperation({
		summary: "Unlock newly reached tiers and get the ones to announce",
	})
	@ApiResponse({ status: 200, type: AchievementCheckDto })
	async checkAchievements(
		@Req() req: AuthenticatedRequest,
	): Promise<AchievementCheckDto> {
		return this.achievements.check(req.user.did);
	}
}
