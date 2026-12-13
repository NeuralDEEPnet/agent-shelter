import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolve } from "node:path";

test("Vite config loads without runtime-only environment variables", () => {
  const root = resolve(import.meta.dirname, "..");
  const probe = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { loadConfigFromFile } from "vite"; const loaded = await loadConfigFromFile({ mode: "production" }, "vite.config.ts", process.cwd(), "silent"); if (!loaded?.config) process.exit(1);',
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        NODE_ENV: "production",
      },
    },
  );

  assert.equal(probe.status, 0, `${probe.stdout}\n${probe.stderr}`);
});
