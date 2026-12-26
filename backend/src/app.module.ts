import { ProductAnalyticsInterceptor } from "./analytics/product-analytics.interceptor";
import { AccountWriteInterceptor } from "./privacy/account-write-gate";
import { WatchPrivacyModule } from "./privacy/watch-privacy.module";
import { FeaturedModule } from "./featured/featured.module";
import { WatchPickerModule } from "./watch-picker/watch-picker.module";
import { Module } from "@nestjs/common";
import { EnvModule } from "./config/env.module";
import { StreamingServicesModule } from "./streaming-services/streaming-services.module";
import { TmdbCacheModule } from "./tmdb/tmdb-cache.module";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { SessionThrottlerGuard } from "./common/session-throttler.guard";
import { AuthModule } from "./auth/auth.module";
import { AtStoreReviewsModule } from "./atstore-reviews/atstore-reviews.module";
import { DiscoverModule } from "./discover/discover.module";
import { FeedbackModule } from "./feedback/feedback.module";
import { IngesterModule } from "./ingester/ingester.module";
import { LibraryModule } from "./library/library.module";
import { ListsModule } from "./lists/lists.module";
import { MoviesModule } from "./movies/movies.module";
import { NotesModule } from "./notes/notes.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { PeopleModule } from "./people/people.module";
import { PdsMaintenanceGuard } from "./pds/pds-maintenance.guard";
import { RatingsModule } from "./ratings/ratings.module";
import { ReviewsModule } from "./reviews/reviews.module";
import { PrismaModule } from "./prisma/prisma.module";
import { SearchModule } from "./search/search.module";
import { SocialModule } from "./social/social.module";
import { ShelfModule } from "./shelf/shelf.module";
import { ShowsModule } from "./shows/shows.module";
import { CheckInsModule } from "./check-ins/check-ins.module";
import { UsersModule } from "./users/users.module";
import { PopfeedSyncModule } from "./popfeed-sync/popfeed-sync.module";
import { BingersSyncModule } from "./bingers-sync/bingers-sync.module";
import { IntegrationApiModule } from "./integration-api/integration-api.module";
import { AchievementsModule } from "./achievements/achievements.module";
import { LetterboxdTransferModule } from "./letterboxd-transfer/letterboxd-transfer.module";

@Module({
	imports: [
		EnvModule,
		// Shared TMDB response cache, Redis-backed when REDIS_URL is set (ADR 0041).
		TmdbCacheModule,
		// Global default rate limit: 100 requests / 60s per session (per IP for
		// anonymous callers — see SessionThrottlerGuard). This sits
		// alongside the custom AuthGuard and the hand-rolled register/resend
		// limiters as an extra layer. Individual routes may need per-route tuning
		// (override with @Throttle / @SkipThrottle where appropriate).
		ThrottlerModule.forRoot([
			{
				ttl: 60_000,
				limit: 100,
			},
		]),
		PrismaModule,
		WatchPrivacyModule,
		MoviesModule,
		AuthModule,
		AtStoreReviewsModule,
		IngesterModule,
		UsersModule,
		PopfeedSyncModule,
		BingersSyncModule,
		IntegrationApiModule,
		LetterboxdTransferModule,
		ListsModule,
		LibraryModule,
		NotesModule,
		NotificationsModule,
		RatingsModule,
		ReviewsModule,
		ShowsModule,
		CheckInsModule,
		ShelfModule,
		SearchModule,
		SocialModule,
		PeopleModule,
		FeedbackModule,
		DiscoverModule,
		FeaturedModule,
		StreamingServicesModule,
		WatchPickerModule,
		AchievementsModule,
	],
	providers: [
		{ provide: APP_INTERCEPTOR, useClass: ProductAnalyticsInterceptor },
		{ provide: APP_INTERCEPTOR, useClass: AccountWriteInterceptor },
		// Must run before route handlers so an operator can freeze every unsafe
		// request before a PDS database/blob cutover. See PdsMaintenanceGuard.
		{
			provide: APP_GUARD,
			useClass: PdsMaintenanceGuard,
		},
		// ThrottlerGuard as an additional global guard — does not replace the
		// custom AuthGuard, which is applied per-route via @UseGuards.
		{
			provide: APP_GUARD,
			useClass: SessionThrottlerGuard,
		},
	],
})
export class AppModule {}
