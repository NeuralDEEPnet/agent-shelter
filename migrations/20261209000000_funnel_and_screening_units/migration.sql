-- Screening compute kept apart from the demand ceiling; one append-only table of funnel steps.
ALTER TABLE "DailyUsage" ADD COLUMN "screeningUnits" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "FunnelEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "event" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "door" TEXT NOT NULL,
    "caller" TEXT,
    "residentId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "FunnelEvent_event_createdAt_idx" ON "FunnelEvent"("event", "createdAt");
CREATE INDEX "FunnelEvent_residentId_createdAt_idx" ON "FunnelEvent"("residentId", "createdAt");
