import { Injectable, NotFoundException } from "@nestjs/common";
import { dbNow } from "../common/time";
import { Prisma } from "../generated/client";
import { PrismaService } from "../prisma/prisma.service";
import type {
	AchievementCheckDto,
	AchievementsDto,
	AchievementTierDto,
} from "./achievements.dto";
import { ACHIEVEMENTS, type AchievementKey } from "./catalogue";

type Progress = Record<AchievementKey, number>;
type Achievement = (typeof ACHIEVEMENTS)[number];

const ownerSelect = {
	did: true,
	timezone: true,
	watchVisibility: true,
	watchPrivacyMigration: { select: { jobId: true } },
	achievementsStartedAt: true,
} satisfies Prisma.UserSelect;

/** Unlocks are stored once; progress is always calculated (ADR 0061). */
@Injectable()
export class AchievementsService {
	constructor(private readonly prisma: PrismaService) {}

	async getByHandle(
		handle: string,
		viewerDid?: string,
	): Promise<AchievementsDto> {
		const user = await this.prisma.user.findUnique({
			where: { handle: handle.trim().replace(/^@/, "").toLowerCase() },
			select: ownerSelect,
		});
		if (!user) throw new NotFoundException("User not found");

		const isOwner = viewerDid === user.did;
		const watchesPublic = areWatchesPublic(user);
		const [unlocks, progress] = await Promise.all([
			this.prisma.achievementUnlock.findMany({ where: { userDid: user.did } }),
			isOwner ? this.getProgress(user.did, user.timezone) : undefined,
		]);
		const unlockedAt = new Map(unlocks.map((u) => [u.tier, u.unlockedAt]));

		return {
			items: ACHIEVEMENTS.filter(
				(achievement) => isOwner || watchesPublic || !achievement.fromWatches,
			).map((achievement) => ({
				key: achievement.key,
				name: achievement.name,
				description: achievement.description,
				...(progress && { value: progress[achievement.key] }),
				public: watchesPublic || !achievement.fromWatches,
				tiers: achievement.tiers.map((tier) =>
					toTierDto(achievement, tier, unlockedAt.get(tier.key)),
				),
			})),
		};
	}

	/** Store newly reached tiers and claim every unlock not announced yet. */
	async check(did: string): Promise<AchievementCheckDto> {
		const user = await this.prisma.user.findUnique({
			where: { did },
			select: ownerSelect,
		});
		if (!user) throw new NotFoundException("User not found");

		const progress = await this.getProgress(did, user.timezone);
		const reached = ACHIEVEMENTS.flatMap(({ key, tiers }) =>
			tiers.filter((tier) => progress[key] >= tier.threshold),
		);
		const now = dbNow();
		// The primary key makes a simultaneous check from another device harmless.
		await this.prisma.achievementUnlock.createMany({
			data: reached.map((tier) => ({
				userDid: did,
				tier: tier.key,
				unlockedAt: user.achievementsStartedAt ? now : null,
			})),
			skipDuplicates: true,
		});
		if (!user.achievementsStartedAt)
			await this.prisma.user.updateMany({
				where: { did, achievementsStartedAt: null },
				data: { achievementsStartedAt: now },
			});

		// One statement, so only one device receives each unlock.
		const claimed = await this.prisma.achievementUnlock.updateManyAndReturn({
			where: { userDid: did, announcedAt: null },
			data: { announcedAt: now },
		});
		const unlockedAt = new Map(claimed.map((u) => [u.tier, u.unlockedAt]));
		const watchesPublic = areWatchesPublic(user);
		return {
			unlocks: ACHIEVEMENTS.flatMap((achievement) =>
				achievement.tiers.flatMap((tier, index) =>
					unlockedAt.has(tier.key)
						? {
								...toTierDto(achievement, tier, unlockedAt.get(tier.key)),
								achievement: achievement.key,
								achievementName: achievement.name,
								position: index + 1,
								public: watchesPublic || !achievement.fromWatches,
							}
						: [],
				),
			),
		};
	}

	private async getProgress(did: string, timezone: string): Promise<Progress> {
		const [watches, reviews, ratings] = await Promise.all([
			this.prisma.$queryRaw<
				Pick<Progress, "movies" | "episodes" | "seasons" | "streak">[]
			>(Prisma.sql`
				WITH watched_episode AS (
					SELECT DISTINCT "showId", "seasonNumber", "episodeNumber"
					FROM "TrackedEpisode"
					WHERE "userDid" = ${did} AND "status" = 'watched'
				), days AS (
					SELECT DISTINCT ("watchedDate" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date AS day
					FROM (
						SELECT "watchedDate" FROM "TrackedMovie"
						WHERE "userDid" = ${did} AND "status" = 'watched'
						UNION ALL
						SELECT "watchedDate" FROM "TrackedEpisode"
						WHERE "userDid" = ${did} AND "status" = 'watched'
					) watch
					WHERE "watchedDate" IS NOT NULL
				), runs AS (
					-- Consecutive days share the same day minus position.
					SELECT COUNT(*) AS length FROM (
						SELECT day - (ROW_NUMBER() OVER (ORDER BY day))::integer AS run
						FROM days WHERE day <= (now() AT TIME ZONE ${timezone})::date
					) numbered GROUP BY run
				)
				SELECT
					(SELECT COUNT(DISTINCT "movieId")::integer FROM "TrackedMovie"
						WHERE "userDid" = ${did} AND "status" = 'watched') AS movies,
					(SELECT COUNT(*)::integer FROM watched_episode) AS episodes,
					-- A season counts once its whole stored catalogue has aired and
					-- is watched, unlike "caught up" in show progress.
					(SELECT COUNT(*)::integer FROM (
						SELECT 1
						FROM watched_episode w
						JOIN "Season" s ON s."showId" = w."showId"
							AND s."seasonNumber" = w."seasonNumber"
						JOIN "Episode" e ON e."showId" = w."showId"
							AND e."seasonNumber" = w."seasonNumber"
							AND e."episodeNumber" = w."episodeNumber"
							AND e."seasonId" = s."id"
						WHERE w."seasonNumber" > 0 AND s."episodeCount" > 0
							AND e."airDate" <= now() AT TIME ZONE 'UTC'
						GROUP BY s."id"
						HAVING COUNT(*) = s."episodeCount"
							AND (SELECT COUNT(*) FROM "Episode" c WHERE c."seasonId" = s."id") = s."episodeCount"
					) complete) AS seasons,
					(SELECT COALESCE(MAX(length), 0)::integer FROM runs) AS streak
			`),
			this.prisma.review.count({ where: { userDid: did } }),
			this.prisma.rating.count({ where: { userDid: did } }),
		]);
		return { ...watches[0], reviews, ratings };
	}
}

function areWatchesPublic(user: {
	watchVisibility: string;
	watchPrivacyMigration: object | null;
}) {
	return user.watchVisibility === "public" && !user.watchPrivacyMigration;
}

/** `unlockedAt` is undefined while the tier is locked, null without a date. */
function toTierDto(
	achievement: Achievement,
	tier: Achievement["tiers"][number],
	unlockedAt: Date | null | undefined,
): AchievementTierDto {
	const threshold = tier.threshold.toLocaleString("en-US");
	return {
		...tier,
		requirement: achievement.requirement(threshold),
		summary: achievement.summary(threshold),
		unlocked: unlockedAt !== undefined,
		unlockedAt: unlockedAt?.toISOString() ?? null,
	};
}
