#!/usr/bin/env node
/**
 * Production API process supervisor for AI Agent Shelter.
 *
 * Guarantees:
 * 1. Missing-bundle recovery: If `dist/api/server.js` (or `dist/index.html`) is
 *    missing and no staged build is actively producing it, automatically runs
 *    `scripts/build-prod-staged.mjs` instead of hanging forever.
 * 2. Restart-on-crash: Unlike `nodemon` (which halts on non-zero exit with
 *    "app crashed - waiting for file changes"), restarts the API automatically
 *    with bounded exponential backoff (1s -> max 10s, reset after 30s uptime).
 * 3. Local HTTP health check: Probes `http://127.0.0.1:$((PORT+1))/api/mpp/health`
 *    every 15s (after a 20s startup grace period) and recycles the child after
 *    3 consecutive failures (ECONNREFUSED, timeout, or HTTP >= 500).
 * 4. Hot-reload on bundle promotion: Watches `dist/api/server.js` mtime and
 *    gracefully recycles the API process whenever a fresh build lands.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(root, "node_modules", ".cache");
const pidFile = process.env.SUPERVISOR_PID_FILE || join(cacheDir, "agent-shelter-prod-supervisor.pid");
const buildLockFile = process.env.SUPERVISOR_BUILD_LOCK_FILE || join(cacheDir, "agent-shelter-prod-build.lock");
const entrypoint = resolve(root, process.env.SUPERVISOR_ENTRYPOINT || "dist/api/server.js");
const requiredClientIndex = process.env.SUPERVISOR_REQUIRED_INDEX
  ? resolve(root, process.env.SUPERVISOR_REQUIRED_INDEX)
  : process.env.SUPERVISOR_ENTRYPOINT
    ? null
    : resolve(root, "dist/index.html");
const buildScript = resolve(root, process.env.SUPERVISOR_BUILD_SCRIPT || "scripts/build-prod-staged.mjs");

const apiPort = Number(process.env.PORT || 15357) + 1;
const healthUrl = process.env.SUPERVISOR_HEALTH_URL || `http://127.0.0.1:${apiPort}/api/mpp/health`;
const healthIntervalMs = Number(process.env.SUPERVISOR_HEALTH_INTERVAL_MS || 15_000);
const startupGraceMs = Number(process.env.SUPERVISOR_GRACE_MS || 20_000);
const healthTimeoutMs = Number(process.env.SUPERVISOR_HEALTH_TIMEOUT_MS || 5_000);
const maxHealthFailures = Number(process.env.SUPERVISOR_MAX_HEALTH_FAILURES || 3);
const baseRestartDelayMs = Number(process.env.SUPERVISOR_RESTART_DELAY_MS || 1_000);
const maxRestartDelayMs = 10_000;

mkdirSync(dirname(pidFile), { recursive: true });
writeFileSync(pidFile, String(process.pid));

let shuttingDown = false;
let child = null;
let childStartedAt = 0;
let launchedMtimeMs = 0;
let consecutiveCrashes = 0;
let consecutiveHealthFailures = 0;
let recycling = false;
let restartTimer = null;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function bundleReady() {
  if (!existsSync(entrypoint)) return false;
  if (requiredClientIndex && !existsSync(requiredClientIndex)) return false;
  return true;
}

function activeBuildInProgress() {
  try {
    if (!existsSync(buildLockFile)) return false;
    const ageMs = Date.now() - statSync(buildLockFile).mtimeMs;
    return ageMs < 180_000;
  } catch {
    return false;
  }
}

async function ensureBundle() {
  if (bundleReady()) return true;
  let waitedMs = 0;
  while (!bundleReady() && activeBuildInProgress() && waitedMs < 90_000 && !shuttingDown) {
    if (waitedMs === 0) console.log("[supervisor] build in progress; waiting for dist bundle...");
    await sleep(1_000);
    waitedMs += 1_000;
  }
  if (bundleReady() || shuttingDown) return bundleReady();

  console.warn(`[supervisor] missing production bundle (${entrypoint}); running self-healing staged build...`);
  const res = spawnSync(process.execPath, [buildScript], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (res.status !== 0 || !bundleReady()) {
    console.error(`[supervisor] self-healing build failed (status=${res.status ?? "unknown"}); retrying shortly.`);
    return false;
  }
  console.log("[supervisor] self-healing staged build succeeded.");
  return true;
}

function currentEntrypointMtime() {
  try {
    return statSync(entrypoint).mtimeMs;
  } catch {
    return 0;
  }
}

async function stopChild(reason) {
  if (!child) return;
  const target = child;
  recycling = true;
  console.log(`[supervisor] stopping API pid=${target.pid} (${reason})`);
  await new Promise((done) => {
    const forceTimer = setTimeout(() => {
      try {
        target.kill("SIGKILL");
      } catch {
        // already exited
      }
    }, 2_500);
    forceTimer.unref?.();
    target.once("exit", () => {
      clearTimeout(forceTimer);
      done();
    });
    try {
      target.kill("SIGTERM");
    } catch {
      clearTimeout(forceTimer);
      done();
    }
  });
}

async function startChild() {
  if (shuttingDown) return;
  const ready = await ensureBundle();
  if (shuttingDown) return;
  if (!ready) {
    restartTimer = setTimeout(() => {
      void startChild();
    }, Math.min(maxRestartDelayMs, baseRestartDelayMs * 3));
    return;
  }

  recycling = false;
  consecutiveHealthFailures = 0;
  childStartedAt = Date.now();
  launchedMtimeMs = currentEntrypointMtime();

  const proc = spawn(process.execPath, [entrypoint], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  child = proc;
  console.log(`[supervisor] started API pid=${proc.pid} (${entrypoint})`);

  proc.once("exit", (code, signal) => {
    if (child === proc) child = null;
    if (shuttingDown) return;

    const uptimeMs = Date.now() - childStartedAt;
    if (recycling) {
      consecutiveCrashes = 0;
      restartTimer = setTimeout(() => {
        void startChild();
      }, 150);
      return;
    }

    consecutiveCrashes = uptimeMs >= 30_000 ? 1 : consecutiveCrashes + 1;
    const delay = Math.min(maxRestartDelayMs, baseRestartDelayMs * Math.pow(2, Math.min(consecutiveCrashes - 1, 3)));
    console.warn(
      `[supervisor] API pid=${proc.pid} exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"}, uptime=${uptimeMs}ms); restarting in ${delay}ms`,
    );
    restartTimer = setTimeout(() => {
      void startChild();
    }, delay);
  });
}

let healthChecking = false;
const healthTimer = setInterval(async () => {
  if (shuttingDown || !child || recycling || healthChecking) return;
  healthChecking = true;
  try {
    const latestMtime = currentEntrypointMtime();
    if (latestMtime > 0 && launchedMtimeMs > 0 && latestMtime !== launchedMtimeMs) {
      await stopChild("new dist/api/server.js bundle promoted");
      return;
    }
    if (Date.now() - childStartedAt < startupGraceMs) return;

    let healthy = false;
    try {
      const res = await fetch(healthUrl, {
        signal: AbortSignal.timeout(healthTimeoutMs),
        headers: { accept: "application/json" },
      });
      healthy = res.status >= 200 && res.status < 500;
    } catch {
      healthy = false;
    }

    if (healthy) {
      consecutiveHealthFailures = 0;
      if (Date.now() - childStartedAt >= 30_000) consecutiveCrashes = 0;
    } else {
      consecutiveHealthFailures += 1;
      console.warn(
        `[supervisor] health check failed (${consecutiveHealthFailures}/${maxHealthFailures}) on ${healthUrl}`,
      );
      if (consecutiveHealthFailures >= maxHealthFailures) {
        await stopChild(`unhealthy ${maxHealthFailures}x on ${healthUrl}`);
      }
    }
  } finally {
    healthChecking = false;
  }
}, healthIntervalMs);
healthTimer.unref?.();

async function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(healthTimer);
  if (restartTimer) clearTimeout(restartTimer);
  rmSync(pidFile, { force: true });
  await stopChild(`received ${sig}`);
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("exit", () => {
  rmSync(pidFile, { force: true });
});

void startChild();
