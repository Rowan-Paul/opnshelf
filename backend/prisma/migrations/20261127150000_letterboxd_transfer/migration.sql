-- CreateTable
CREATE TABLE "LetterboxdTransfer" (
    "id" TEXT NOT NULL,
    "userDid" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'matching',
    "files" JSONB NOT NULL,
    "options" JSONB,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "LetterboxdTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LetterboxdTransferTitle" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "movieId" TEXT,

    CONSTRAINT "LetterboxdTransferTitle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LetterboxdTransferItem" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "titleId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "choice" TEXT,
    "outcome" TEXT,
    "reason" TEXT,

    CONSTRAINT "LetterboxdTransferItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LetterboxdTransfer_userDid_createdAt_idx" ON "LetterboxdTransfer"("userDid", "createdAt");

-- CreateIndex
CREATE INDEX "LetterboxdTransfer_status_nextRunAt_idx" ON "LetterboxdTransfer"("status", "nextRunAt");

-- CreateIndex
CREATE INDEX "LetterboxdTransferTitle_transferId_status_idx" ON "LetterboxdTransferTitle"("transferId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "LetterboxdTransferTitle_transferId_name_year_key" ON "LetterboxdTransferTitle"("transferId", "name", "year");

-- CreateIndex
CREATE INDEX "LetterboxdTransferItem_transferId_outcome_position_idx" ON "LetterboxdTransferItem"("transferId", "outcome", "position");

-- CreateIndex
CREATE UNIQUE INDEX "LetterboxdTransferItem_transferId_kind_sourceKey_key" ON "LetterboxdTransferItem"("transferId", "kind", "sourceKey");

-- AddForeignKey
ALTER TABLE "LetterboxdTransfer" ADD CONSTRAINT "LetterboxdTransfer_userDid_fkey" FOREIGN KEY ("userDid") REFERENCES "User"("did") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LetterboxdTransferTitle" ADD CONSTRAINT "LetterboxdTransferTitle_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "LetterboxdTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LetterboxdTransferItem" ADD CONSTRAINT "LetterboxdTransferItem_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "LetterboxdTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LetterboxdTransferItem" ADD CONSTRAINT "LetterboxdTransferItem_titleId_fkey" FOREIGN KEY ("titleId") REFERENCES "LetterboxdTransferTitle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
