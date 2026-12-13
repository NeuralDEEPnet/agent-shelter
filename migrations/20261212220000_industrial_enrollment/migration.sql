CREATE TABLE "IndustrialEnrollment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "session" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "IndustrialEnrollment_session_key" ON "IndustrialEnrollment"("session");
