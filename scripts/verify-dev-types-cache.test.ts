import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canReuseApiTypes, canSeedExistingApiTypes, computeApiTypesFingerprint } from "./dev-types-cache.mjs";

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
