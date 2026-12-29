#!/usr/bin/env node
import { appendFileSync, closeSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const prismaCli = join(root, "node_modules", "prisma", "build", "index.js");
const logFile = join(root, "api-prod.log");
const SQLITE_BUSY_PATTERN = /database is locked|SQLITE_BUSY|sqlite(?:\s+error)?\s*:\s*busy/i;

export function isSqliteBusyError(error) {
  return SQLITE_BUSY_PATTERN.test(error instanceof Error ? error.message : String(error));
}

/** Retry only Prisma's SQLite lock-acquisition failures; never repeat other migration errors. */
export async function runWithSqliteBusyRetry(runOnce, {
  maxAttempts = 8,
  baseDelayMs = 500,
  maxDelayMs = 4_000,
  wait = sleep,
  onRetry = () => {},
} = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await runOnce();
    } catch (error) {
      if (!isSqliteBusyError(error) || attempt === maxAttempts) throw error;
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      onRetry({ nextAttempt: attempt + 1, maxAttempts, delayMs });
      await wait(delayMs);
    }
  }
}

function runPrismaMigrateDeploy() {
  return new Promise((resolveRun, rejectRun) => {
    const logFd = openSync(logFile, "a", 0o600);
    let outputTail = "";
    let settled = false;
    const child = spawn(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: root,
      env: process.env,
      stdio: ["inherit", "pipe", "pipe"],
    });

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      closeSync(logFd);
      callback(value);
    };

    const forward = (stream, chunk) => {
      appendFileSync(logFd, chunk);
      process[stream].write(chunk);
      outputTail = `${outputTail}${chunk.toString("utf8")}`.slice(-8_000);
    };

    child.stdout.on("data", (chunk) => forward("stdout", chunk));
    child.stderr.on("data", (chunk) => forward("stderr", chunk));
    child.once("error", (error) => finish(rejectRun, error));
    child.once("close", (code, signal) => {
      if (code === 0) {
        finish(resolveRun);
        return;
      }
      const status = signal ? `terminated by ${signal}` : `exited with status ${code ?? "unknown"}`;
      const error = new Error(`prisma migrate deploy ${status}${outputTail ? `: ${outputTail}` : ""}`);
      finish(rejectRun, error);
    });
  });
}

async function main() {
  await runWithSqliteBusyRetry(runPrismaMigrateDeploy, {
    onRetry: ({ nextAttempt, maxAttempts, delayMs }) => {
      console.warn(`[prod:migrations] SQLite database is busy; retrying (${nextAttempt}/${maxAttempts}) in ${delayMs}ms.`);
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`[prod:migrations] ${error instanceof Error ? error.message : "Migration failed."}`);
    process.exitCode = 1;
  });
}
