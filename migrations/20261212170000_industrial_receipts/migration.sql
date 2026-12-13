CREATE TABLE "IndustrialReceipt" (
 "customer" TEXT NOT NULL, "requestKey" TEXT NOT NULL,
 "period" TEXT NOT NULL, "slot" INTEGER NOT NULL,
 "payload" TEXT NOT NULL, "result" TEXT NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("customer", "requestKey")
);
CREATE UNIQUE INDEX "IndustrialReceipt_period_slot_key" ON "IndustrialReceipt"("period","slot");
