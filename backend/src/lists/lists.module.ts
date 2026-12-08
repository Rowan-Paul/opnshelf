import { forwardRef, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { MoviesModule } from "../movies/movies.module";
import { PrismaModule } from "../prisma/prisma.module";
import { ShowsModule } from "../shows/shows.module";
import { ListAddRetryService } from "./list-add-retry.service";
import { ListAddRetryStore } from "./list-add-retry-store";
import { ListsController } from "./lists.controller";
import { ListsService } from "./lists.service";

@Module({
	imports: [
		PrismaModule,
		forwardRef(() => MoviesModule),
		forwardRef(() => ShowsModule),
		forwardRef(() => AuthModule),
	],
	controllers: [ListsController],
	providers: [ListsService, ListAddRetryService, ListAddRetryStore],
	exports: [ListsService],
})
export class ListsModule {}
