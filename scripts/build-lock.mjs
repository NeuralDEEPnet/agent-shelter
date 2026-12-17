import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function readLock(lockFile) {
  try {
    const value = JSON.parse(readFileSync(lockFile, "utf8"));
    if (!Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.token !== "string") return null;
    return value;
  } catch {
    return null;
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Acquire a process-owned lock. The returned release callback only removes this caller's lock. */
export function acquireBuildLock(lockFile) {
  mkdirSync(dirname(lockFile), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = randomUUID();
    let fd;
    let created = false;
    try {
      fd = openSync(lockFile, "wx", 0o600);
      created = true;
      writeFileSync(fd, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }));
      closeSync(fd);
      fd = undefined;

      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = readLock(lockFile);
        if (current?.pid === process.pid && current.token === token) {
          try {
            unlinkSync(lockFile);
          } catch (error) {
            if (error?.code !== "ENOENT") throw error;
          }
        }
      };
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      if (created) {
        try {
          unlinkSync(lockFile);
        } catch {
          // Preserve the original lock-write error.
        }
      }
      if (error?.code !== "EEXIST") throw error;

      const existing = readLock(lockFile);
      if (!existing) {
        throw new Error(`Production build lock at ${lockFile} is unreadable; inspect it before removing it.`);
      }
      if (processIsAlive(existing.pid)) {
        throw new Error(`Another production build is already running (pid ${existing.pid}).`);
      }

      // A hard-killed build cannot run its signal cleanup. Reclaim its stale lock,
      // but only if it still contains the same owner token we just inspected.
      const latest = readLock(lockFile);
      if (latest?.pid !== existing.pid || latest.token !== existing.token) continue;
      try {
        unlinkSync(lockFile);
      } catch (unlinkError) {
        if (unlinkError?.code !== "ENOENT") throw unlinkError;
      }
    }
  }

  throw new Error(`Could not acquire production build lock at ${lockFile}; retry after the active build finishes.`);
}
