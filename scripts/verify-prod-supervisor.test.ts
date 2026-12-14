import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

async function reserveFreePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (!addr || typeof addr === "string") {
        s.close();
        fail(new Error("Could not reserve port"));
        return;
      }
      const port = addr.port;
      s.close(() => done(port));
    });
    s.once("error", fail);
  });
}

async function waitForJson(url: string, predicate: (body: Record<string, unknown>) => boolean, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (res.status === 200) {
        const body = (await res.json()) as Record<string, unknown>;
        if (predicate(body)) return body;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test("production supervisor rebuilds a missing bundle, restarts on crash, and recycles after consecutive health-check failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shelter-supervisor-"));
  const port = await reserveFreePort();
  const entry = join(dir, "server.mjs");
  const builder = join(dir, "build.mjs");
  const counterFile = join(dir, "boots.txt");
  const pidFile = join(dir, "supervisor.pid");
  const lockFile = join(dir, "build.lock");

  const serverCode = `
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const countPath = ${JSON.stringify(counterFile)};
const boot = (existsSync(countPath) ? Number(readFileSync(countPath, "utf8")) : 0) + 1;
writeFileSync(countPath, String(boot));

let poisoned = false;
const srv = createServer((req, res) => {
  if (req.url === "/crash") {
    res.writeHead(200);
    res.end("crashing");
    setTimeout(() => process.exit(1), 10);
    return;
  }
  if (req.url === "/poison") {
    poisoned = true;
    res.writeHead(200);
    res.end("poisoned");
    return;
  }
  if (req.url === "/api/mpp/health") {
    if (poisoned) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ state: "unhealthy", boot }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ state: "ready", boot, pid: process.pid }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(${port}, "127.0.0.1");
process.once("SIGTERM", () => srv.close(() => process.exit(0)));
`;

  // Deliberately do NOT write `entry` yet — `builder` creates it to prove missing-bundle auto-rebuild.
  writeFileSync(
    builder,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(entry)}, ${JSON.stringify(serverCode)});\n`,
  );

  const supervisorScript = resolve(import.meta.dirname, "supervise-prod-api.mjs");
  const proc = spawn(process.execPath, [supervisorScript], {
    cwd: resolve(import.meta.dirname, ".."),
    stdio: "pipe",
    env: {
      ...process.env,
      SUPERVISOR_ENTRYPOINT: entry,
      SUPERVISOR_BUILD_SCRIPT: builder,
      SUPERVISOR_PID_FILE: pidFile,
      SUPERVISOR_BUILD_LOCK_FILE: lockFile,
      SUPERVISOR_HEALTH_URL: `http://127.0.0.1:${port}/api/mpp/health`,
      SUPERVISOR_GRACE_MS: "150",
      SUPERVISOR_HEALTH_INTERVAL_MS: "120",
      SUPERVISOR_HEALTH_TIMEOUT_MS: "300",
      SUPERVISOR_MAX_HEALTH_FAILURES: "3",
      SUPERVISOR_RESTART_DELAY_MS: "120",
    },
  });

  try {
    // 1. Missing bundle auto-rebuilt & boot #1 comes online
    const b1 = await waitForJson(`http://127.0.0.1:${port}/api/mpp/health`, (j) => j.boot === 1);
    assert.equal(b1.boot, 1);

    // 2. Crash recovery -> boot #2 comes online automatically
    await fetch(`http://127.0.0.1:${port}/crash`);
    const b2 = await waitForJson(`http://127.0.0.1:${port}/api/mpp/health`, (j) => j.boot === 2);
    assert.equal(b2.boot, 2);
    assert.notEqual(b2.pid, b1.pid);

    // 3. Health-check failure (3x HTTP 503) -> recycled automatically into boot #3
    await fetch(`http://127.0.0.1:${port}/poison`);
    const b3 = await waitForJson(`http://127.0.0.1:${port}/api/mpp/health`, (j) => j.boot === 3);
    assert.equal(b3.boot, 3);
    assert.notEqual(b3.pid, b2.pid);
  } finally {
    proc.kill("SIGTERM");
    await new Promise<void>((done) => {
      const t = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, 2_000);
      proc.once("exit", () => {
        clearTimeout(t);
        done();
      });
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
