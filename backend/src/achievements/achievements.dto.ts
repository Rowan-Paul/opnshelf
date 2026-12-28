import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class AchievementTierDto {
	@ApiProperty({
		description: "Stable key, also used in shared links",
		example: "projectionist",
	})
	key!: string;

	@ApiProperty({ example: "Projectionist" })
	name!: string;

	@ApiProperty({ example: 500 })
	threshold!: number;

	@ApiProperty({ example: "Watch 500 different movies" })
	requirement!: string;

	@ApiProperty({ example: "500 different movies watched" })
	summary!: string;

	@ApiProperty()
	unlocked!: boolean;

	@ApiProperty({
		type: String,
		format: "date-time",
		nullable: true,
		description:
			"When Opnshelf noticed the unlock. Null while locked, and for history that existed before Achievements.",
	})
	unlockedAt!: string | null;
}

export class AchievementDto {
	@ApiProperty({
		description:
			"Stable key: movies, episodes, seasons, streak, reviews or ratings. Clients must accept keys they do not know.",
		example: "movies",
	})
	key!: string;

	@ApiProperty({ example: "Movies" })
	name!: string;

	@ApiProperty()
	description!: string;

	@ApiPropertyOptional({
		description: "Current progress. Only present for the owner.",
	})
	value?: number;

	@ApiProperty({
		description: "Whether other people can see this Achievement",
	})
	public!: boolean;

	@ApiProperty({ type: [AchievementTierDto] })
	tiers!: AchievementTierDto[];
}

export class AchievementsDto {
	@ApiProperty({
		type: [AchievementDto],
		description: "Achievements the viewer may see; hidden ones are left out",
	})
	items!: AchievementDto[];
}

export class AchievementUnlockDto extends AchievementTierDto {
	@ApiProperty({ description: "Key of the Achievement", example: "movies" })
	achievement!: string;

	@ApiProperty({ example: "Movies" })
	achievementName!: string;

	@ApiProperty({
		description: "Place of the tier within its Achievement, from 1",
		example: 5,
	})
	position!: number;

	@ApiProperty({
		description: "Whether other people can open this unlock",
	})
	public!: boolean;
}

export class AchievementCheckDto {
	@ApiProperty({
		type: [AchievementUnlockDto],
		description:
			"Unlocks to announce now. Each unlock is returned once per account.",
	})
	unlocks!: AchievementUnlockDto[];
}
