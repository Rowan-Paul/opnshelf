ALTER TABLE "IntegrationConnection" ADD COLUMN "pendingRateLimitWarnings" TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMP(3)[];
