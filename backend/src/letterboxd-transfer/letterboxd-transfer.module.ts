import { forwardRef, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ListsModule } from "../lists/lists.module";
import { MoviesModule } from "../movies/movies.module";
import { PrismaModule } from "../prisma/prisma.module";
import { RatingsModule } from "../ratings/ratings.module";
import { LetterboxdTransferController } from "./letterboxd-transfer.controller";
import { LetterboxdTransferService } from "./letterboxd-transfer.service";

@Module({
	imports: [
		PrismaModule,
		MoviesModule,
		RatingsModule,
		ListsModule,
		forwardRef(() => AuthModule),
	],
	controllers: [LetterboxdTransferController],
	providers: [LetterboxdTransferService],
})
export class LetterboxdTransferModule {}
