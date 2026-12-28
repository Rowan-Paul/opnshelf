import { expect, it, vi } from "vitest";
import { captureProductEvent } from "../analytics/capture";
import { dbDateOf } from "../common/time";
import { parseEnvironment } from "../config/env.schema";
import type { PrismaService } from "../prisma/prisma.service";
import { AchievementsService } from "./achievements.service";
import { ACHIEVEMENTS } from "./catalogue";

vi.mock("../analytics/capture", () => ({ captureProductEvent: vi.fn() }));

it("reports new unlocks once claimed, not those reached before Achievements existed", async () => {
	const did = "did:plc:fixture";
	const [achievement] = ACHIEVEMENTS;
	const unlockedAt = dbDateOf("2026-12-20T12:00:00Z");
	const prisma = {
		user: {
			findUnique: async () => ({
				did,
				timezone: "UTC",
				watchVisibility: "public",
				watchPrivacyMigration: null,
				achievementsStartedAt: unlockedAt,
				achievementUnlocks: ACHIEVEMENTS.flatMap(({ tiers }) =>
					tiers.map((tier) => ({ tier: tier.key })),
				),
			}),
		},
		achievementUnlock: {
			updateManyAndReturn: async () => [
				{ tier: achievement.tiers[0].key, unlockedAt: null },
				{ tier: achievement.tiers[1].key, unlockedAt },
			],
		},
		$queryRaw: async () => [{ movies: 0, episodes: 0, seasons: 0, streak: 0 }],
	};
	const service = new AchievementsService(
		prisma as unknown as PrismaService,
		parseEnvironment({}),
	);
	await expect(service.check(did)).resolves.toMatchObject({
		unlocks: [{ position: 1 }, { position: 2 }],
	});
	expect(
		vi.mocked(captureProductEvent).mock.calls.map((call) => call.slice(1)),
	).toEqual([
		[
			did,
			"achievement_unlocked",
			{ achievement: achievement.key, tier: 2 },
			`achievement_unlocked:${did}:${achievement.tiers[1].key}`,
			unlockedAt,
		],
	]);
});
