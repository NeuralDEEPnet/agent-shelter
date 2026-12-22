import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function isWithin(parent, file) {
  const rel = relative(parent, file);
  return rel === "" || (!rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && rel !== ".." && !isAbsolute(rel));
}

function collectModules(entryFile, compilerOptions, allowedRoots) {
  const pending = [entryFile];
  const visited = new Set();

  while (pending.length > 0) {
    const candidate = pending.pop();
    if (!candidate || !existsSync(candidate)) continue;

    let file;
    try {
      file = realpathSync(candidate);
    } catch {
      continue;
    }
    if (!allowedRoots.some((allowedRoot) => isWithin(allowedRoot, file))) continue;
    // Third-party dependencies inside node_modules (including shared/mpp-kit/node_modules)
    // are already tracked by package-lock.json and must not be traversed individually.
    if (file.split(/[\\/]/).includes("node_modules")) continue;
    if (visited.has(file)) continue;
    visited.add(file);

    const content = readFileSync(file, "utf8");
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const specifiers = new Set();

    for (const ref of source.referencedFiles) {
      pending.push(resolve(dirname(file), ref.fileName));
    }

    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        specifiers.add(node.moduleSpecifier.text);
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        specifiers.add(node.argument.literal.text);
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length === 1 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        specifiers.add(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    }

    visit(source);
    for (const specifier of specifiers) {
      const result = ts.resolveModuleName(specifier, file, compilerOptions, ts.sys).resolvedModule;
      if (result?.resolvedFileName) pending.push(result.resolvedFileName);
    }
  }

  return [...visited].sort();
}

export function collectApiTypeInputs(projectRoot) {
  const appRoot = resolve(projectRoot);
  const sharedRoot = resolve(appRoot, "../shared");
  const configPath = join(appRoot, "tsconfig.api-types.json");
  const configRead = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configRead.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configRead.error.messageText, "\n"));
  }
  const parsed = ts.parseJsonConfigFileContent(configRead.config, ts.sys, appRoot, undefined, configPath);
  if (parsed.errors.length > 0) {
    throw new Error(parsed.errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")).join("\n"));
  }

  const files = new Set([
    ...collectModules(join(appRoot, "src/api/procedures.ts"), parsed.options, [appRoot, sharedRoot]),
    join(appRoot, "tsconfig.json"),
    configPath,
    join(appRoot, "package-lock.json"),
    join(appRoot, "schema.prisma"),
    join(appRoot, "scripts/dev-types-cache.mjs"),
  ]);
  return [...files].filter(existsSync).map((file) => realpathSync(file)).sort();
}

export function computeApiTypesFingerprint(projectRoot) {
  const appRoot = resolve(projectRoot);
  const hash = createHash("sha256");
  for (const canonical of collectApiTypeInputs(appRoot)) {
    hash.update(relative(appRoot, canonical) || ".").update("\0");
    hash.update(readFileSync(canonical)).update("\0");
  }
  return hash.digest("hex");
}

export function canReuseApiTypes({ outputExists, cachedFingerprint, currentFingerprint }) {
  return outputExists && Boolean(cachedFingerprint) && cachedFingerprint === currentFingerprint;
}

export function canSeedExistingApiTypes(projectRoot, outputFile) {
  if (!existsSync(outputFile)) return false;
  const outputTime = statSync(outputFile).mtimeMs;
  // package-lock.json is generated locally in this workspace and may be newer
  // than a valid declaration bundle simply because dependencies were installed.
  // Its content still participates in the fingerprint after the initial seed.
  return collectApiTypeInputs(projectRoot)
    .filter((file) => relative(resolve(projectRoot), file) !== "package-lock.json")
    .every((file) => statSync(file).mtimeMs <= outputTime);
}

function generateApiTypes(projectRoot = root) {
  const appRoot = resolve(projectRoot);
  const outputFile = join(appRoot, "dev-api-exports.d.ts");
  const tempFile = `${outputFile}.${process.pid}.tmp`;
  const cacheDir = join(appRoot, "node_modules/.cache");
  const cacheFile = join(cacheDir, "agent-shelter-dev-api-types.sha256");
  const force = process.argv.includes("--force");
  const fingerprint = computeApiTypesFingerprint(appRoot);
  const cachedFingerprint = existsSync(cacheFile) ? readFileSync(cacheFile, "utf8").trim() : "";

  if (!force && canReuseApiTypes({ outputExists: existsSync(outputFile), cachedFingerprint, currentFingerprint: fingerprint })) {
    rmSync(tempFile, { force: true });
    console.log("[dev:types] API declaration inputs are unchanged; reusing the existing bundle.");
    return 0;
  }
  if (!force && !cachedFingerprint && canSeedExistingApiTypes(appRoot, outputFile)) {
    rmSync(tempFile, { force: true });
    mkdirSync(cacheDir, { recursive: true });
    const cacheTemp = `${cacheFile}.${process.pid}.tmp`;
    writeFileSync(cacheTemp, `${fingerprint}\n`);
    renameSync(cacheTemp, cacheFile);
    console.log("[dev:types] existing declarations postdate all API type inputs; cached them without rebuilding.");
    return 0;
  }

  const tscBin = join(appRoot, "node_modules/.bin/tsc");
  const dtsBin = join(appRoot, "node_modules/.bin/dts-bundle-generator");
  const stageDir = join(appRoot, `.dts-stage-${process.pid}`);

  mkdirSync(cacheDir, { recursive: true });
  rmSync(tempFile, { force: true });
  rmSync(stageDir, { recursive: true, force: true });

  try {
    // Stage 1: Emit concrete .d.ts files with tsc (resolves all Prisma & Zod inferred
    // return types accurately without holding dts-bundle-generator's AST bundler in RAM).
    const tscEnv = {
      ...process.env,
      NODE_OPTIONS: "--max-old-space-size=1024 --max-semi-space-size=16",
    };
    const tscResult = spawnSync(
      process.execPath,
      [tscBin, "-p", join(appRoot, "tsconfig.api-types.json"), "--noEmit", "false", "--emitDeclarationOnly", "--declaration", "--outDir", stageDir],
      { cwd: appRoot, stdio: "inherit", env: tscEnv, timeout: 90_000 },
    );
    if (tscResult.error) throw tscResult.error;
    const emittedEntry = join(stageDir, "src/api/procedures.d.ts");
    if (tscResult.status !== 0 || !existsSync(emittedEntry)) {
      rmSync(tempFile, { force: true });
      console.error(`[dev:types] declaration emit failed (status=${tscResult.status ?? "unknown"}, signal=${tscResult.signal ?? "none"}); kept the previous bundle untouched.`);
      return tscResult.status ?? 1;
    }

    // Stage 2: Bundle only the emitted declarations in isolation from node_modules/Prisma/Zod
    // internals (none of which are exported in dev-api-exports.d.ts).
    writeFileSync(
      join(stageDir, "ext-stub.d.ts"),
      [
        "export declare const db: {",
        "  bounty: { create: (...args: unknown[]) => Promise<InternalOnly> };",
        "  overflowTicket: { findUnique: (...args: unknown[]) => Promise<InternalOnly | null> };",
        "  $transaction: (...args: unknown[]) => Promise<unknown>;",
        "};",
        "export type PrismaClient = typeof db;",
        "declare const SHELTER_INTERNAL_TYPE_MUST_NOT_EXPORT: unique symbol;",
        "type InternalOnly = { readonly [SHELTER_INTERNAL_TYPE_MUST_NOT_EXPORT]: never };",
        "export declare const z: InternalOnly;",
        "export type ZodType<T = unknown> = InternalOnly & { readonly output: T };",
        "export type Route = InternalOnly;",
        'export type ChatTurn = { role: "user" | "assistant"; content: string };',
        "",
      ].join("\n"),
    );
    const bundleConfigPath = join(stageDir, "tsconfig.bundle.json");
    writeFileSync(
      bundleConfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            skipLibCheck: true,
            types: [],
            paths: {
              "@/api/db": ["./ext-stub.d.ts"],
              "@/../generated/client": ["./ext-stub.d.ts"],
              "@neuraldeep/model-router": ["./ext-stub.d.ts"],
              "@neuraldeep/mpp-kit": ["./ext-stub.d.ts"],
              zod: ["./ext-stub.d.ts"],
              "@/*": ["./src/*"],
            },
          },
          include: ["src/api/procedures.d.ts"],
        },
        null,
        2,
      ),
    );

    const dtsEnv = {
      ...process.env,
      NODE_OPTIONS: "--max-old-space-size=512 --max-semi-space-size=16",
    };
    const result = spawnSync(
      process.execPath,
      [dtsBin, "--out-file", tempFile, "--no-check", "--disable-symlinks-following", "--project", bundleConfigPath, "--external-inlines", "@babel/types", "--", emittedEntry],
      { cwd: appRoot, stdio: "inherit", env: dtsEnv, timeout: 30_000 },
    );
    if (result.error) throw result.error;
    if (result.status !== 0 || !existsSync(tempFile) || readFileSync(tempFile).length === 0) {
      rmSync(tempFile, { force: true });
      console.error(`[dev:types] declaration generation failed (status=${result.status ?? "unknown"}, signal=${result.signal ?? "none"}); kept the previous bundle untouched.`);
      return result.status ?? 1;
    }

    // Isolation shims are NEVER valid public contracts. If a future RPC starts
    // exporting one, stop rather than silently weakening its type safety.
    const generated = readFileSync(tempFile, "utf8");
    if (/SHELTER_INTERNAL_TYPE_MUST_NOT_EXPORT|ext-stub|\bInternalOnly\b/.test(generated)) {
      throw new Error("An internal-only type reached the public API. Add an explicit RPC DTO before bundling.");
    }
    if (computeApiTypesFingerprint(appRoot) !== fingerprint) {
      throw new Error("API sources changed during generation. Previous declarations preserved; rerun after edits finish.");
    }

    renameSync(tempFile, outputFile);
    const cacheTemp = `${cacheFile}.${process.pid}.tmp`;
    writeFileSync(cacheTemp, `${fingerprint}\n`);
    renameSync(cacheTemp, cacheFile);
    console.log("[dev:types] generated and cached the current API declaration bundle.");
    return 0;
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
    rmSync(tempFile, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = generateApiTypes();
  } catch (error) {
    console.error(`[dev:types] ${error instanceof Error ? error.message : "Unexpected declaration generation failure."}`);
    process.exitCode = 1;
  }
}
