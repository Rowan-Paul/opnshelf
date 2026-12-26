import {
	Controller,
	Get,
	Header,
	Param,
	ParseIntPipe,
	UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { WatchReadGuard } from "../privacy/watch-access";
import { YearInReviewDto } from "./year-in-review.dto";
import { YearInReviewService } from "./year-in-review.service";

@ApiTags("shelf")
@Controller("users/:userDid/year-in-review")
@UseGuards(OptionalAuthGuard, WatchReadGuard)
export class YearInReviewController {
	constructor(private readonly yearInReview: YearInReviewService) {}

	@Get(":year")
	@Header("Cache-Control", "private, no-store")
	@ApiOperation({ summary: "Get a User's Year in Review" })
	@ApiResponse({ status: 200, type: YearInReviewDto })
	@ApiResponse({ status: 403, description: "These Watches are private" })
	@ApiResponse({ status: 404, description: "Unknown User or future year" })
	getYearInReview(
		@Param("userDid") userDid: string,
		@Param("year", ParseIntPipe) year: number,
	): Promise<YearInReviewDto> {
		return this.yearInReview.getYearInReview(userDid, year);
	}
}
