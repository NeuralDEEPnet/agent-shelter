import { test } from "node:test";
import assert from "node:assert/strict";
import { isSqliteBusyError, runWithSqliteBusyRetry } from "./prod-migrations-retry.mjs";

test("production migration retries SQLite lock errors with capped exponential backoff", async () => {
  let calls = 0;
  const waits: number[] = [];
  const retries: Array<{ nextAttempt: number; maxAttempts: number; delayMs: number }> = [];

  const result = await runWithSqliteBusyRetry(async () => {
    calls += 1;
    if (calls < 4) throw new Error("SQLite database error: database is locked");
    return "migrated";
  }, {
    wait: async (ms) => { waits.push(ms); },
    onRetry: (retry) => retries.push(retry),
  });

  assert.equal(result, "migrated");
  assert.equal(calls, 4);
  assert.deepEqual(waits, [500, 1_000, 2_000]);
  assert.deepEqual(retries.map(({ nextAttempt }) => nextAttempt), [2, 3, 4]);
});

test("production migration does not retry non-lock failures", async () => {
  let calls = 0;
  await assert.rejects(
    runWithSqliteBusyRetry(async () => {
      calls += 1;
      throw new Error("P3009: a previous migration failed");
    }, { wait: async () => assert.fail("unexpected retry") }),
    /P3009/,
  );
  assert.equal(calls, 1);
});

test("production migration stops after its retry budget", async () => {
  let calls = 0;
  await assert.rejects(
    runWithSqliteBusyRetry(async () => {
      calls += 1;
      throw new Error("SQLITE_BUSY");
    }, { maxAttempts: 3, wait: async () => {} }),
    /SQLITE_BUSY/,
  );
  assert.equal(calls, 3);
});

test("SQLite lock classifier is narrow and recognizes common busy diagnostics", () => {
  assert.equal(isSqliteBusyError(new Error("database is locked")), true);
  assert.equal(isSqliteBusyError("SQLITE_BUSY: database is busy"), true);
  assert.equal(isSqliteBusyError(new Error("P3009: migration failed")), false);
});
