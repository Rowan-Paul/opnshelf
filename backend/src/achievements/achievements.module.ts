import { forwardRef, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PrismaModule } from "../prisma/prisma.module";
import { AchievementsController } from "./achievements.controller";
import { AchievementsService } from "./achievements.service";

@Module({
	imports: [PrismaModule, forwardRef(() => AuthModule)],
	controllers: [AchievementsController],
	providers: [AchievementsService],
})
export class AchievementsModule {}
