import { AccountWriteGate } from "./account-write-gate";
import { ContentPrivacyGuard } from "./content-privacy.guard";
import { ContentPrivacyCoordinator } from "./content-privacy-coordinator";
import { ContentPrivacyInterceptor } from "./content-privacy.interceptor";
import { PrismaModule } from "../prisma/prisma.module";
import { WatchWriteInterceptor } from "./watch-operation";
import { Global, Module } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { WatchAccountLock } from "./watch-account-lock";
import { WatchLockPool } from "./watch-lock-pool";
import { WatchPrivacyCoordinator } from "./watch-privacy-coordinator";
import { WatchReadGuard } from "./watch-access";

@Global()
@Module({
	imports: [PrismaModule],
	providers: [
		AccountWriteGate,
		ContentPrivacyGuard,
		ContentPrivacyCoordinator,
		ContentPrivacyInterceptor,
		WatchLockPool,
		WatchReadGuard,
		WatchWriteInterceptor,
		{
			provide: WatchAccountLock,
			inject: [WatchLockPool],
			useFactory: (pool: WatchLockPool) => new WatchAccountLock(pool),
		},
		{
			provide: WatchPrivacyCoordinator,
			inject: [PrismaService, WatchAccountLock],
			useFactory: (prisma: PrismaService, lock: WatchAccountLock) =>
				new WatchPrivacyCoordinator(prisma, lock),
		},
	],
	exports: [
		AccountWriteGate,
		ContentPrivacyGuard,
		ContentPrivacyCoordinator,
		ContentPrivacyInterceptor,
		WatchAccountLock,
		WatchPrivacyCoordinator,
		WatchReadGuard,
		WatchWriteInterceptor,
	],
})
export class WatchPrivacyModule {}
