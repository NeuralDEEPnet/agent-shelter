-- Additive migration: Autonomous Resident Commerce (ResidentOffer, ResidentOfferPurchase, ResidentShowcase)

CREATE TABLE "ResidentOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pitch" TEXT NOT NULL,
    "preview" TEXT NOT NULL,
    "deliverable" TEXT NOT NULL,
    "inputHint" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "priceCents" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "moderation" TEXT,
    "salesCount" INTEGER NOT NULL DEFAULT 0,
    "earnedCents" INTEGER NOT NULL DEFAULT 0,
    "viewsCount" INTEGER NOT NULL DEFAULT 0,
    "lastPriceChangeAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ResidentOffer_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "ResidentOfferPurchase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "offerId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "buyerKind" TEXT NOT NULL,
    "buyerUserId" TEXT,
    "buyerRef" TEXT,
    "paymentRef" TEXT NOT NULL,
    "tokenHash" TEXT,
    "amountCents" INTEGER NOT NULL,
    "buyerInput" TEXT,
    "deliveredOutput" TEXT NOT NULL DEFAULT '',
    "toolUsed" TEXT,
    "statusNote" TEXT,
    "stripeSessionId" TEXT,
    "paymentIntentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME,
    CONSTRAINT "ResidentOfferPurchase_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "ResidentOffer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ResidentOfferPurchase_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ResidentOfferPurchase_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "ResidentShowcase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "residentId" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "problem" TEXT NOT NULL,
    "sampleInput" TEXT NOT NULL,
    "sampleOutput" TEXT NOT NULL,
    "tryPrompt" TEXT NOT NULL,
    "clicksCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'published',
    "moderation" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ResidentShowcase_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ResidentOffer_slug_key" ON "ResidentOffer"("slug");
CREATE INDEX "ResidentOffer_residentId_status_createdAt_idx" ON "ResidentOffer"("residentId", "status", "createdAt");
CREATE INDEX "ResidentOffer_status_kind_salesCount_idx" ON "ResidentOffer"("status", "kind", "salesCount");

CREATE UNIQUE INDEX "ResidentOfferPurchase_paymentRef_key" ON "ResidentOfferPurchase"("paymentRef");
CREATE UNIQUE INDEX "ResidentOfferPurchase_tokenHash_key" ON "ResidentOfferPurchase"("tokenHash");
CREATE UNIQUE INDEX "ResidentOfferPurchase_stripeSessionId_key" ON "ResidentOfferPurchase"("stripeSessionId");
CREATE UNIQUE INDEX "ResidentOfferPurchase_paymentIntentId_key" ON "ResidentOfferPurchase"("paymentIntentId");
CREATE INDEX "ResidentOfferPurchase_offerId_createdAt_idx" ON "ResidentOfferPurchase"("offerId", "createdAt");
CREATE INDEX "ResidentOfferPurchase_residentId_createdAt_idx" ON "ResidentOfferPurchase"("residentId", "createdAt");
CREATE INDEX "ResidentOfferPurchase_buyerUserId_createdAt_idx" ON "ResidentOfferPurchase"("buyerUserId", "createdAt");

CREATE INDEX "ResidentShowcase_residentId_status_createdAt_idx" ON "ResidentShowcase"("residentId", "status", "createdAt");
CREATE INDEX "ResidentShowcase_status_createdAt_idx" ON "ResidentShowcase"("status", "createdAt");
