import { Injectable, NotFoundException } from "@nestjs/common";
import { captureProductEvent } from "../analytics/capture";
import { BackendEnv } from "../config/env.schema";
import { userByHandleOrDid } from "../common/user-identifier";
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

const ALL_KEYS = ACHIEVEMENTS.map(({ key }) => key);

const ownerSelect = {
	did: true,
	timezone: true,
	watchVisibility: true,
	watchPrivacyMigration: { select: { jobId: true } },
	achievementsStartedAt: true,
} satisfies Prisma.UserSelect;

/**
 * Unlocks are stored once and progress never is (ADR 0061). The owner's profile
 * calculates all of it, a check only what still has a tier left to unlock.
 */
@Injectable()
export class AchievementsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly config: BackendEnv,
	) {}

	async getByHandle(
		handleOrDid: string,
		viewerDid?: string,
	): Promise<AchievementsDto> {
		const user = await this.prisma.user.findUnique({
			where: userByHandleOrDid(handleOrDid),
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
			select: {
				...ownerSelect,
				achievementUnlocks: { select: { tier: true } },
			},
		});
		if (!user) throw new NotFoundException("User not found");

		// An unlock is never taken back, so only tracks with a tier left need progress.
		const stored = new Set(user.achievementUnlocks.map(({ tier }) => tier));
		const locked = ACHIEVEMENTS.map(({ key, tiers }) => ({
			key,
			tiers: tiers.filter((tier) => !stored.has(tier.key)),
		})).filter(({ tiers }) => tiers.length > 0);
		const progress = await this.getProgress(
			did,
			user.timezone,
			locked.map(({ key }) => key),
		);
		const reached = locked.flatMap(({ key, tiers }) =>
			tiers.filter((tier) => progress[key] >= tier.threshold),
		);
		const now = dbNow();
		// The primary key makes a simultaneous check from another device harmless.
		if (reached.length > 0)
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
		for (const achievement of ACHIEVEMENTS)
			achievement.tiers.forEach((tier, index) => {
				// No date means it was reached before Achievements existed.
				const at = unlockedAt.get(tier.key);
				if (at)
					captureProductEvent(
						this.config,
						did,
						"achievement_unlocked",
						{ achievement: achievement.key, tier: index + 1 },
						`achievement_unlocked:${did}:${tier.key}`,
						at,
					);
			});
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

	/** Tracks outside `keys` are not calculated and come back as 0. */
	private async getProgress(
		did: string,
		timezone: string,
		keys: AchievementKey[] = ALL_KEYS,
	): Promise<Progress> {
		const wanted = (key: AchievementKey) => keys.includes(key);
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
					CASE WHEN ${wanted("movies")} THEN (
						SELECT COUNT(DISTINCT "movieId")::integer FROM "TrackedMovie"
						WHERE "userDid" = ${did} AND "status" = 'watched'
					) ELSE 0 END AS movies,
					CASE WHEN ${wanted("episodes")} THEN (
						SELECT COUNT(*)::integer FROM watched_episode
					) ELSE 0 END AS episodes,
					-- A season counts once its whole stored catalogue has aired and
					-- is watched, unlike "caught up" in show progress. Grouping first
					-- reads each season's Episodes once, and only if enough are watched.
					CASE WHEN ${wanted("seasons")} THEN (
						SELECT COUNT(*)::integer
						FROM (
							SELECT "showId", "seasonNumber", array_agg("episodeNumber") AS numbers
							FROM watched_episode
							WHERE "seasonNumber" > 0
							GROUP BY "showId", "seasonNumber"
						) w
						JOIN "Season" s ON s."showId" = w."showId"
							AND s."seasonNumber" = w."seasonNumber"
							AND s."episodeCount" > 0
							AND s."episodeCount" <= cardinality(w.numbers)
						CROSS JOIN LATERAL (
							SELECT COUNT(*) AS stored, COUNT(*) FILTER (
								WHERE e."airDate" <= now() AT TIME ZONE 'UTC'
									AND e."showId" = w."showId"
									AND e."seasonNumber" = w."seasonNumber"
									AND e."episodeNumber" = ANY (w.numbers)
							) AS completed
							FROM "Episode" e WHERE e."seasonId" = s."id"
						) catalogue
						WHERE catalogue.stored = s."episodeCount"
							AND catalogue.completed = s."episodeCount"
					) ELSE 0 END AS seasons,
					CASE WHEN ${wanted("streak")} THEN (
						SELECT COALESCE(MAX(length), 0)::integer FROM runs
					) ELSE 0 END AS streak
			`),
			wanted("reviews")
				? this.prisma.review.count({ where: { userDid: did } })
				: 0,
			wanted("ratings")
				? this.prisma.rating.count({ where: { userDid: did } })
				: 0,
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
