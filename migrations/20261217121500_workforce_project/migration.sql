CREATE TABLE "WorkforceProject" (
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "revision" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL,
  PRIMARY KEY ("userId", "role"),
  CONSTRAINT "WorkforceProject_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
