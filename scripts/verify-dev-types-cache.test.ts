import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve, relative } from "node:path";
import { canReuseApiTypes, canSeedExistingApiTypes, collectApiTypeInputs, computeApiTypesFingerprint } from "./dev-types-cache.mjs";

test("RPC declaration inputs exclude the HTTP machine-route graph", () => {
  const root = resolve(import.meta.dirname, "..");
  const inputs = new Set(collectApiTypeInputs(root).map((file) => relative(root, file)));
  assert.equal(inputs.has("src/api/machine.ts"), false);
  assert.equal(inputs.has("src/api/services/prerender.ts"), false);
  assert.equal(inputs.has("src/lib/legal.ts"), false);
  assert.equal([...inputs].some((file) => file.split(/[\\/]/).includes("node_modules")), false);
});

test("declaration-only isolation cannot replace installed SDK types during application checks", () => {
  const root = resolve(import.meta.dirname, "..");
  const config = JSON.parse(readFileSync(join(root, "tsconfig.api-types.json"), "utf8"));
  assert.deepEqual(config.include, ["src/api/procedures.ts"]);
  assert.equal(config.compilerOptions?.paths?.stripe, undefined);
  assert.equal(config.compilerOptions?.paths?.mppx, undefined);
  const script = readFileSync(join(root, "scripts/dev-types-cache.mjs"), "utf8");
  assert.match(script, /SHELTER_INTERNAL_TYPE_MUST_NOT_EXPORT/);
  assert.match(script, /before bundling/);
  assert.match(script, /finally\s*\{[\s\S]*rmSync\(stageDir/);
});

test("API declaration fingerprint follows imported contracts but ignores unrelated UI helpers", () => {
  const root = mkdtempSync(join(tmpdir(), "shelter-api-types-cache-"));
  const apiDir = join(root, "src/api");
  const libDir = join(root, "src/lib");
  mkdirSync(apiDir, { recursive: true });
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", paths: { "@/*": ["./src/*"] } } }));
  writeFileSync(join(root, "tsconfig.api-types.json"), JSON.stringify({ extends: "./tsconfig.json", include: ["src/api/procedures.ts"] }));
  writeFileSync(join(root, "package-lock.json"), "{\"lockfileVersion\":3}");
  writeFileSync(join(root, "schema.prisma"), "generator client {}\n");
  writeFileSync(join(apiDir, "procedures.ts"), 'import type { PublicView } from "@/api/public-view"; export function getPublicView(): PublicView { throw new Error(); }');
  writeFileSync(join(apiDir, "public-view.ts"), "export interface PublicView { title: string }\n");
  writeFileSync(join(libDir, "format.ts"), "export function format(value: number) { return String(value); }\n");
  const output = join(root, "dev-api-exports.d.ts");

  try {
    const first = computeApiTypesFingerprint(root);
    assert.equal(canReuseApiTypes({ outputExists: true, cachedFingerprint: first, currentFingerprint: first }), true);
    assert.equal(canReuseApiTypes({ outputExists: false, cachedFingerprint: first, currentFingerprint: first }), false);
    writeFileSync(output, "// generated types\n");
    const outputTime = Date.now() + 10_000;
    utimesSync(output, new Date(outputTime), new Date(outputTime));
    utimesSync(join(root, "package-lock.json"), new Date(outputTime + 10_000), new Date(outputTime + 10_000));
    assert.equal(canSeedExistingApiTypes(root, output), true);

    writeFileSync(join(libDir, "format.ts"), "export function format(value: number) { return value.toFixed(2); }\n");
    assert.equal(computeApiTypesFingerprint(root), first);

    writeFileSync(join(apiDir, "public-view.ts"), "export interface PublicView { title: string; count: number }\n");
    assert.notEqual(computeApiTypesFingerprint(root), first);
    utimesSync(join(apiDir, "public-view.ts"), new Date(outputTime + 10_000), new Date(outputTime + 10_000));
    assert.equal(canSeedExistingApiTypes(root, output), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
