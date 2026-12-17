-- Additive migration: separate promotional slot reservations, isolated non-royalty bonus ledger, and redemption split tracking.

CREATE TABLE "PromoCampaignLock" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "PromoSlotReservation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "slotNumber" INTEGER,
    "userId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "pollTokenHash" TEXT,
    "paidAmountCents" INTEGER NOT NULL,
    "bonusAmountCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "statusNote" TEXT,
    "checkoutSessionId" TEXT,
    "checkoutUrl" TEXT,
    "checkoutExpiresAt" DATETIME,
    "paymentIntentId" TEXT,
    "verifiedCustomerHash" TEXT,
    "stripeCustomerHash" TEXT,
    "customerEmailHash" TEXT,
    "refundedPaidCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" DATETIME,
    "expiredAt" DATETIME,
    "revokedAt" DATETIME,
    CONSTRAINT "PromoSlotReservation_slotNumber_bounds" CHECK ("slotNumber" IS NULL OR ("slotNumber" >= 1 AND "slotNumber" <= 100))
);

CREATE TABLE "PromoBonusGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "verifiedCustomerHash" TEXT NOT NULL,
    "stripeCustomerHash" TEXT,
    "customerEmailHash" TEXT,
    "checkoutSessionId" TEXT NOT NULL,
    "paymentIntentId" TEXT,
    "grantedCents" INTEGER NOT NULL,
    "remainingCents" INTEGER NOT NULL,
    "heldCents" INTEGER NOT NULL DEFAULT 0,
    "spentCents" INTEGER NOT NULL DEFAULT 0,
    "revokedCents" INTEGER NOT NULL DEFAULT 0,
    "expiredCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "activatedAt" DATETIME NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "revokeReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PromoBonusGrant_balances_nonnegative" CHECK ("remainingCents" >= 0 AND "heldCents" >= 0 AND "spentCents" >= 0 AND "revokedCents" >= 0 AND "expiredCents" >= 0)
);

CREATE TABLE "PromoBonusEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "grantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "deltaCents" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "PromoRedemption" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "purchaseKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "residentSlug" TEXT NOT NULL,
    "offerSlug" TEXT,
    "totalCents" INTEGER NOT NULL,
    "bonusCents" INTEGER NOT NULL,
    "paidCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "restoredBonusCents" INTEGER NOT NULL DEFAULT 0,
    "restoredPaidCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "PromoSlotReservation_requestKey_key" ON "PromoSlotReservation"("requestKey");
CREATE UNIQUE INDEX "PromoSlotReservation_checkoutSessionId_key" ON "PromoSlotReservation"("checkoutSessionId");
CREATE UNIQUE INDEX "PromoSlotReservation_paymentIntentId_key" ON "PromoSlotReservation"("paymentIntentId");
CREATE UNIQUE INDEX "PromoSlotReservation_campaignId_slotNumber_key" ON "PromoSlotReservation"("campaignId", "slotNumber");
CREATE INDEX "PromoSlotReservation_campaignId_status_idx" ON "PromoSlotReservation"("campaignId", "status");
CREATE INDEX "PromoSlotReservation_campaignId_userId_idx" ON "PromoSlotReservation"("campaignId", "userId");

CREATE UNIQUE INDEX "PromoBonusGrant_reservationId_key" ON "PromoBonusGrant"("reservationId");
CREATE UNIQUE INDEX "PromoBonusGrant_checkoutSessionId_key" ON "PromoBonusGrant"("checkoutSessionId");
CREATE UNIQUE INDEX "PromoBonusGrant_paymentIntentId_key" ON "PromoBonusGrant"("paymentIntentId");
CREATE UNIQUE INDEX "PromoBonusGrant_campaignId_userId_key" ON "PromoBonusGrant"("campaignId", "userId");
CREATE UNIQUE INDEX "PromoBonusGrant_campaignId_verifiedCustomerHash_key" ON "PromoBonusGrant"("campaignId", "verifiedCustomerHash");
CREATE UNIQUE INDEX "PromoBonusGrant_campaignId_stripeCustomerHash_key" ON "PromoBonusGrant"("campaignId", "stripeCustomerHash");
CREATE UNIQUE INDEX "PromoBonusGrant_campaignId_customerEmailHash_key" ON "PromoBonusGrant"("campaignId", "customerEmailHash");
CREATE INDEX "PromoBonusGrant_userId_status_expiresAt_idx" ON "PromoBonusGrant"("userId", "status", "expiresAt");

CREATE UNIQUE INDEX "PromoBonusEntry_reference_key" ON "PromoBonusEntry"("reference");
CREATE INDEX "PromoBonusEntry_userId_createdAt_idx" ON "PromoBonusEntry"("userId", "createdAt");
CREATE INDEX "PromoBonusEntry_grantId_createdAt_idx" ON "PromoBonusEntry"("grantId", "createdAt");

CREATE UNIQUE INDEX "PromoRedemption_requestKey_key" ON "PromoRedemption"("requestKey");
CREATE UNIQUE INDEX "PromoRedemption_purchaseKind_targetId_key" ON "PromoRedemption"("purchaseKind", "targetId");
CREATE INDEX "PromoRedemption_userId_createdAt_idx" ON "PromoRedemption"("userId", "createdAt");
