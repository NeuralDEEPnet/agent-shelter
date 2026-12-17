import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireBuildLock } from "./build-lock.mjs";

test("production build lock prevents overlap and only its owner releases it", () => {
  const dir = mkdtempSync(join(tmpdir(), "shelter-build-lock-"));
  const lockFile = join(dir, "build.lock");

  try {
    const release = acquireBuildLock(lockFile);
    const ownedLock = readFileSync(lockFile, "utf8");
    assert.throws(() => acquireBuildLock(lockFile), /already running/);
    assert.equal(readFileSync(lockFile, "utf8"), ownedLock);

    release();
    assert.equal(existsSync(lockFile), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("production build lock reclaims an owner process that no longer exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "shelter-build-lock-stale-"));
  const lockFile = join(dir, "build.lock");

  try {
    writeFileSync(lockFile, JSON.stringify({ pid: 2_147_483_647, token: "stale" }));
    const release = acquireBuildLock(lockFile);
    const lock = JSON.parse(readFileSync(lockFile, "utf8")) as { pid: number; token: string };
    assert.equal(lock.pid, process.pid);
    assert.notEqual(lock.token, "stale");
    release();
    assert.equal(existsSync(lockFile), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
