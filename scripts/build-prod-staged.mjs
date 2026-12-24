#!/usr/bin/env node
/**
 * Zero-downtime staged production build for AI Agent Shelter.
 *
 * Why this exists:
 * Running `vite build` directly against live `dist/` triggers Vite's default
 * `emptyOutDir: true`, which deletes `dist/index.html`, `dist/assets/*`, and
 * `dist/api/server.js` BEFORE bundling starts. If an external publish runner
 * times out or aborts mid-build ("The operation was aborted"), `dist/` is left
 * half-wiped without `index.html` or `api/server.js`, taking production down.
 *
 * This script builds both client and SSR API bundles into isolated staging
 * directories under `node_modules/.cache/` (same filesystem as `dist/`) and
 * promotes them into `dist/` via atomic renames ONLY after both builds succeed.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireBuildLock } from "./build-lock.mjs";
import { BuildInterruptedError, createBuildChildRunner } from "./build-child.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(root, "node_modules", ".cache");
const lockFile = join(cacheDir, "agent-shelter-prod-build.lock");
const stagingRoot = join(cacheDir, "agent-shelter-build-staging");
const clientStaging = join(stagingRoot, "client");
const apiStaging = join(stagingRoot, "api");
const distDir = join(root, "dist");
const distApiDir = join(distDir, "api");

mkdirSync(cacheDir, { recursive: true });
let releaseBuildLock;
try {
  releaseBuildLock = acquireBuildLock(lockFile);
} catch (error) {
  console.error(`[prod:build] ${error instanceof Error ? error.message : "Could not acquire the build lock."}`);
  process.exit(1);
}

const buildRunner = createBuildChildRunner();
let cleanedUp = false;
const cleanup = () => {
  if (cleanedUp) return;
  cleanedUp = true;
  rmSync(stagingRoot, { recursive: true, force: true });
  releaseBuildLock();
};

async function runVite(args) {
  const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
  await buildRunner.run(process.execPath, [viteBin, ...args], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
}

async function build() {
  try {
    rmSync(stagingRoot, { recursive: true, force: true });
    mkdirSync(clientStaging, { recursive: true });
    mkdirSync(apiStaging, { recursive: true });

    await runVite(["build", "--outDir", clientStaging, "--emptyOutDir"]);
    await runVite(["build", "--config", "vite.config.api.ts", "--outDir", apiStaging, "--emptyOutDir"]);
    buildRunner.throwIfInterrupted();

    const stagedIndex = join(clientStaging, "index.html");
    const stagedServer = join(apiStaging, "server.js");
    if (!existsSync(stagedIndex) || statSync(stagedIndex).size === 0) {
      throw new Error("Staged client build did not produce a valid index.html");
    }
    if (!existsSync(stagedServer) || statSync(stagedServer).size === 0) {
      throw new Error("Staged API build did not produce a valid server.js");
    }

    // 1. Promote API bundle atomically (`dist/api/assets/*` first, then `dist/api/server.js`)
    mkdirSync(join(distApiDir, "assets"), { recursive: true });
    const stagedApiAssets = join(apiStaging, "assets");
    if (existsSync(stagedApiAssets)) {
      for (const entry of readdirSync(stagedApiAssets)) {
        cpSync(join(stagedApiAssets, entry), join(distApiDir, "assets", entry), { recursive: true, force: true });
      }
    }
    const serverTmp = join(distApiDir, `.server.js.tmp.${process.pid}`);
    copyFileSync(stagedServer, serverTmp);
    renameSync(serverTmp, join(distApiDir, "server.js"));

    // 2. Promote client static files & assets atomically (`dist/index.html` promoted last)
    mkdirSync(distDir, { recursive: true });
    const stagedClientAssets = join(clientStaging, "assets");
    const liveClientAssets = join(distDir, "assets");
    const oldClientAssets = join(distDir, `.assets-old-${process.pid}`);
    if (existsSync(stagedClientAssets)) {
      rmSync(oldClientAssets, { recursive: true, force: true });
      if (existsSync(liveClientAssets)) {
        renameSync(liveClientAssets, oldClientAssets);
      }
      renameSync(stagedClientAssets, liveClientAssets);
      rmSync(oldClientAssets, { recursive: true, force: true });
    }

    for (const entry of readdirSync(clientStaging)) {
      if (entry === "assets" || entry === "index.html") continue;
      cpSync(join(clientStaging, entry), join(distDir, entry), { recursive: true, force: true });
    }

    const indexTmp = join(distDir, `.index.html.tmp.${process.pid}`);
    copyFileSync(stagedIndex, indexTmp);
    renameSync(indexTmp, join(distDir, "index.html"));
  } catch (error) {
    console.error(`[prod:build] ${error instanceof Error ? error.message : "Production build failed."}`);
    process.exitCode = error instanceof BuildInterruptedError
      ? (error.signal === "SIGINT" ? 130 : 143)
      : 1;
  } finally {
    buildRunner.dispose();
    cleanup();
  }
}

await build();
