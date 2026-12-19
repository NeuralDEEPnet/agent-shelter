-- Stripe crypto onramp sessions (test mode only).
CREATE TABLE "OnrampSession" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "status" TEXT NOT NULL,
  "livemode" BOOLEAN NOT NULL DEFAULT false,
  "network" TEXT NOT NULL,
  "currency" TEXT NOT NULL,
  "sourceCurrency" TEXT NOT NULL DEFAULT 'eur',
  "sourceAmountCents" INTEGER,
  "sourceTotal" TEXT,
  "destinationAmount" TEXT,
  "walletHint" TEXT,
  "callerHash" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  "finishedAt" DATETIME
);
CREATE INDEX "OnrampSession_callerHash_createdAt_idx" ON "OnrampSession"("callerHash", "createdAt");
CREATE INDEX "OnrampSession_createdAt_idx" ON "OnrampSession"("createdAt");
CREATE INDEX "OnrampSession_finishedAt_idx" ON "OnrampSession"("finishedAt");
