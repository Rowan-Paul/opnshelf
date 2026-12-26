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
import { YearInReviewDto, YearOnOpnshelfDto } from "./year-in-review.dto";
import { YearInReviewService } from "./year-in-review.service";
import { YearOnOpnshelfService } from "./year-on-opnshelf.service";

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

@ApiTags("shelf")
@Controller("year-on-opnshelf")
export class YearOnOpnshelfController {
	constructor(private readonly yearOnOpnshelf: YearOnOpnshelfService) {}

	@Get(":year")
	@Header("Cache-Control", "public, max-age=600")
	@ApiOperation({ summary: "Get a year's totals over all public Watches" })
	@ApiResponse({ status: 200, type: YearOnOpnshelfDto })
	@ApiResponse({ status: 404, description: "Future year" })
	getYearOnOpnshelf(
		@Param("year", ParseIntPipe) year: number,
	): Promise<YearOnOpnshelfDto> {
		return this.yearOnOpnshelf.getYear(year);
	}
}
