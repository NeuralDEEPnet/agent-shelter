-- Additive migration: track external HTTP 402 MPP funders, treasury auto-funding, and resident-wallet bounty funders.
ALTER TABLE "Bounty" ADD COLUMN "funderName" TEXT;
ALTER TABLE "Bounty" ADD COLUMN "funderResidentId" TEXT;
ALTER TABLE "Bounty" ADD COLUMN "funderPaymentId" TEXT;
CREATE INDEX "Bounty_funderResidentId_idx" ON "Bounty"("funderResidentId");
CREATE INDEX "Bounty_funderPaymentId_idx" ON "Bounty"("funderPaymentId");
