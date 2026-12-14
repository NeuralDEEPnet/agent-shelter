#!/usr/bin/env node
/**
 * Crash-restart supervisor for `vite preview` (`prod:vite`).
 * Ensures the frontend/prerender proxy server on `$PORT` comes back automatically
 * if `vite preview` ever crashes, while honoring clean `SIGTERM`/`SIGINT` stops.
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pidFile = join(root, "node_modules", ".cache", "agent-shelter-prod-vite-supervisor.pid");
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");

mkdirSync(dirname(pidFile), { recursive: true });
writeFileSync(pidFile, String(process.pid));

let shuttingDown = false;
let child = null;

function start() {
  if (shuttingDown) return;
  const proc = spawn(process.execPath, [viteBin, "preview", "--host", "0.0.0.0"], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  child = proc;
  proc.once("exit", (code, signal) => {
    if (child === proc) child = null;
    if (shuttingDown) return;
    console.warn(`[vite-supervisor] vite preview exited (code=${code ?? "null"}, signal=${signal ?? "null"}); restarting in 1000ms`);
    setTimeout(start, 1_000);
  });
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  rmSync(pidFile, { force: true });
  if (!child) process.exit(0);
  const target = child;
  target.once("exit", () => process.exit(0));
  try {
    target.kill("SIGTERM");
  } catch {
    process.exit(0);
  }
  setTimeout(() => {
    try {
      target.kill("SIGKILL");
    } catch {
      // ignore
    }
    process.exit(0);
  }, 2_000).unref();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
process.once("exit", () => rmSync(pidFile, { force: true }));

start();
