-- Existing Users stay NULL: their first check unlocks earlier history without a
-- date (ADR 0061). The default then marks every later account as started.
ALTER TABLE "User" ADD COLUMN "achievementsStartedAt" TIMESTAMP(3);
ALTER TABLE "User" ALTER COLUMN "achievementsStartedAt" SET DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "AchievementUnlock" (
    "userDid" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "unlockedAt" TIMESTAMP(3),
    "announcedAt" TIMESTAMP(3),

    CONSTRAINT "AchievementUnlock_pkey" PRIMARY KEY ("userDid","tier")
);

-- AddForeignKey
ALTER TABLE "AchievementUnlock" ADD CONSTRAINT "AchievementUnlock_userDid_fkey" FOREIGN KEY ("userDid") REFERENCES "User"("did") ON DELETE CASCADE ON UPDATE CASCADE;
