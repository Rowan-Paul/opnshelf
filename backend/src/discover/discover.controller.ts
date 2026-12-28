import { Controller, Get, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import type { AuthenticatedRequest } from "../auth/types";
import { LocalRead } from "../auth/local-read";
import {
	BecauseYouWatchedResponseDto,
	DiscoverSectionResponseDto,
	PopularOnYourServicesResponseDto,
} from "./dto/discover.dto";
import { DiscoverService } from "./discover.service";

@ApiTags("discover")
@Controller("discover")
export class DiscoverController {
	constructor(private readonly discoverService: DiscoverService) {}

	@Get("popular-on-your-services")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiOperation({
		summary: "Popular movies and shows on your Streaming Services",
	})
	@ApiResponse({ status: 200, type: PopularOnYourServicesResponseDto })
	async popularOnYourServices(@Req() req: AuthenticatedRequest) {
		return this.discoverService.popularOnYourServices(req.user.did);
	}

	@Get("trending")
	@ApiOperation({ summary: "Trending movies and shows this week" })
	@ApiResponse({ status: 200, type: DiscoverSectionResponseDto })
	async trending() {
		return this.discoverService.trending();
	}

	@Get("onboarding")
	@ApiOperation({ summary: "Movies and shows for the onboarding swipe deck" })
	@ApiResponse({ status: 200, type: DiscoverSectionResponseDto })
	async onboarding() {
		return this.discoverService.onboarding();
	}

	@Get("from-follows")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiOperation({
		summary: "Titles the people you follow watched or rated highly",
	})
	@ApiResponse({ status: 200, type: DiscoverSectionResponseDto })
	async fromFollows(@Req() req: AuthenticatedRequest) {
		return this.discoverService.fromFollows(req.user.did);
	}

	@Get("because-you-watched")
	@LocalRead()
	@UseGuards(AuthGuard)
	@ApiOperation({
		summary: "Recommendation rows seeded from your recent watches",
	})
	@ApiResponse({ status: 200, type: BecauseYouWatchedResponseDto })
	async becauseYouWatched(@Req() req: AuthenticatedRequest) {
		return this.discoverService.becauseYouWatched(req.user.did);
	}
}
