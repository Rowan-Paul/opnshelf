-- Null means the User has not been asked yet (ADR 0059).
ALTER TABLE "User" ADD COLUMN "blueskyCheckInPosts" BOOLEAN;
