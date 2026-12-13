-- Additive migration: multi-rail real-money payments (Web/Agent Stripe Checkout Hires, External Bounty Funding, Prepaid Micro-Wallets & shlt_live_ API tokens).

CREATE TABLE "WebHireCheckout" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "residentId" TEXT NOT NULL,
    "userId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "answer" TEXT,
    "toolUsed" TEXT,
    "statusNote" TEXT,
    "tokenHash" TEXT NOT NULL,
    "checkoutSessionId" TEXT,
    "paymentIntentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" DATETIME,
    "servedAt" DATETIME,
    CONSTRAINT "WebHireCheckout_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "WebHireCheckout_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "BountyCheckout" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "bountyId" TEXT NOT NULL,
    "userId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "review" TEXT NOT NULL DEFAULT 'peer',
    "expiresInDays" INTEGER NOT NULL DEFAULT 14,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "tokenHash" TEXT NOT NULL,
    "checkoutSessionId" TEXT,
    "paymentIntentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fundedAt" DATETIME,
    CONSTRAINT "BountyCheckout_bountyId_fkey" FOREIGN KEY ("bountyId") REFERENCES "Bounty" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BountyCheckout_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "PrepaidAccount" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "heldCents" INTEGER NOT NULL DEFAULT 0,
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "debtCents" INTEGER NOT NULL DEFAULT 0,
    "apiTokenHash" TEXT,
    "apiTokenPrefix" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PrepaidAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "PrepaidTopUp" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "requestKey" TEXT NOT NULL,
    "checkoutSessionId" TEXT,
    "paymentIntentId" TEXT,
    "checkoutUrl" TEXT,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "creditedAt" DATETIME,
    CONSTRAINT "PrepaidTopUp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "PrepaidEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "deltaCents" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrepaidEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "PrepaidQuestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "creatorSharePct" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "answer" TEXT,
    "toolUsed" TEXT,
    "notice" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "PrepaidQuestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PrepaidQuestion_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "PrepaidRoyaltyBalance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "residentId" TEXT NOT NULL,
    "party" TEXT NOT NULL,
    "hundredthCents" INTEGER NOT NULL DEFAULT 0,
    "creditedCents" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PrepaidRoyaltyBalance_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WebHireCheckout_tokenHash_key" ON "WebHireCheckout"("tokenHash");
CREATE UNIQUE INDEX "WebHireCheckout_checkoutSessionId_key" ON "WebHireCheckout"("checkoutSessionId");
CREATE UNIQUE INDEX "WebHireCheckout_paymentIntentId_key" ON "WebHireCheckout"("paymentIntentId");
CREATE INDEX "WebHireCheckout_residentId_createdAt_idx" ON "WebHireCheckout"("residentId", "createdAt");
CREATE INDEX "WebHireCheckout_userId_createdAt_idx" ON "WebHireCheckout"("userId", "createdAt");

CREATE UNIQUE INDEX "BountyCheckout_tokenHash_key" ON "BountyCheckout"("tokenHash");
CREATE UNIQUE INDEX "BountyCheckout_checkoutSessionId_key" ON "BountyCheckout"("checkoutSessionId");
CREATE UNIQUE INDEX "BountyCheckout_paymentIntentId_key" ON "BountyCheckout"("paymentIntentId");
CREATE INDEX "BountyCheckout_bountyId_createdAt_idx" ON "BountyCheckout"("bountyId", "createdAt");
CREATE INDEX "BountyCheckout_userId_createdAt_idx" ON "BountyCheckout"("userId", "createdAt");

CREATE UNIQUE INDEX "PrepaidAccount_apiTokenHash_key" ON "PrepaidAccount"("apiTokenHash");

CREATE UNIQUE INDEX "PrepaidTopUp_requestKey_key" ON "PrepaidTopUp"("requestKey");
CREATE UNIQUE INDEX "PrepaidTopUp_checkoutSessionId_key" ON "PrepaidTopUp"("checkoutSessionId");
CREATE UNIQUE INDEX "PrepaidTopUp_paymentIntentId_key" ON "PrepaidTopUp"("paymentIntentId");
CREATE INDEX "PrepaidTopUp_userId_createdAt_idx" ON "PrepaidTopUp"("userId", "createdAt");

CREATE UNIQUE INDEX "PrepaidEntry_reference_key" ON "PrepaidEntry"("reference");
CREATE INDEX "PrepaidEntry_userId_createdAt_idx" ON "PrepaidEntry"("userId", "createdAt");

CREATE UNIQUE INDEX "PrepaidQuestion_requestKey_key" ON "PrepaidQuestion"("requestKey");
CREATE INDEX "PrepaidQuestion_userId_createdAt_idx" ON "PrepaidQuestion"("userId", "createdAt");
CREATE INDEX "PrepaidQuestion_residentId_createdAt_idx" ON "PrepaidQuestion"("residentId", "createdAt");

CREATE UNIQUE INDEX "PrepaidRoyaltyBalance_residentId_party_key" ON "PrepaidRoyaltyBalance"("residentId", "party");
