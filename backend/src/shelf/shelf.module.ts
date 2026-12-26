import { forwardRef } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { ShelfController } from "./shelf.controller";
import { ShelfService } from "./shelf.service";
import {
	YearInReviewController,
	YearOnOpnshelfController,
} from "./year-in-review.controller";
import { YearInReviewService } from "./year-in-review.service";
import { YearOnOpnshelfService } from "./year-on-opnshelf.service";

@Module({
	imports: [forwardRef(() => AuthModule), PrismaModule],
	controllers: [
		ShelfController,
		YearInReviewController,
		YearOnOpnshelfController,
	],
	providers: [ShelfService, YearInReviewService, YearOnOpnshelfService],
	exports: [ShelfService],
})
export class ShelfModule {}
