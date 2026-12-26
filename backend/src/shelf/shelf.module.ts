import { forwardRef } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { ShelfController } from "./shelf.controller";
import { ShelfService } from "./shelf.service";
import { YearInReviewController } from "./year-in-review.controller";
import { YearInReviewService } from "./year-in-review.service";

@Module({
	imports: [forwardRef(() => AuthModule), PrismaModule],
	controllers: [ShelfController, YearInReviewController],
	providers: [ShelfService, YearInReviewService],
	exports: [ShelfService],
})
export class ShelfModule {}
