-- Null means the User has not been asked yet (ADR 0060).
ALTER TABLE "User" ADD COLUMN "blueskyCheckInPosts" BOOLEAN;
