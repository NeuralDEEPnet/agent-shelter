#!/usr/bin/env node
// Publish what changed in the Adaptive app folder to GitHub without undoing anyone else's work,
// and (with --sync) bring everyone else's merged work back into the app folder.
//
//   node scripts/publish-to-github.mjs "what changed"          # commit, merge with main, push main
//   node scripts/publish-to-github.mjs "what changed" --sync   # ...then update the app folder
//   flags: --dry-run  --branch-only  --allow-revert  --allow-mass-delete  --base <commit>
//
// The old push script copied the whole folder over main. That was rejected when main had moved,
// and after a fetch it silently removed work merged by other people. This one commits the folder
// on top of the commit it was last level with, then lets Git merge that with main (three-way).
// It never force-pushes. Settings for each app are in scripts/publish.config.json.
//
// Exit codes: 0 done, 1 refused (nothing pushed), 2 pushed to a branch for someone to merge.

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIR_ANYWHERE = new Set([".git", "node_modules", "__pycache__"]);
const SKIP_TOP_DIR = new Set(["dist", "dist-ssr", "dist-wall", "generated", "logs"]);
const SKIP_FILE = [/^\.env(\..*)?$/, /\.env$/, /\.db$/, /\.db-(shm|wal)$/, /\.sqlite/, /\.log$/, /\.pem$/, /\.key$/, /^\.DS_Store$/, /^\.zerogpu-quota.*\.json$/];
// Rewritten by npm on every machine. GitHub's copy wins.
const GENERATED = new Set(["package-lock.json"]);
const SECRET = /(nvapi-[A-Za-z0-9_-]{20,}|\bhf_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{10,}|rk_live_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abp]-[A-Za-z0-9-]{20,}|AKIA(?!IOSFODNN7EXAMPLE)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|AQ\.[A-Za-z0-9_-]{35,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
const MASS_DELETE = 20;

class Refused extends Error {}

const expand = (path) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
const matches = (path, list) => list.some((item) => path === item || path.startsWith(`${item}/`));

function walk(root, rel = "", out = []) {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIR_ANYWHERE.has(entry.name) && !SKIP_TOP_DIR.has(path)) walk(root, path, out);
    } else if (entry.isFile() && (entry.name === ".env.example" || !SKIP_FILE.some((re) => re.test(entry.name)))) {
      out.push(path);
    }
  }
  return out;
}

const toRepoPaths = (text) =>
  text.replace(/"file:\.\.\/shared\/([\w-]+)"/g, '"file:./packages/$1"').replace(/"\.\.\/shared\/([\w-]+)"/g, '"packages/$1"');
const toAppPaths = (text, vendored) =>
  vendored.reduce((t, name) => t.replaceAll(`"file:./packages/${name}"`, `"file:../shared/${name}"`), text);
const withoutVersion = (text) => {
  try {
    const json = JSON.parse(text);
    delete json.version;
    return JSON.stringify(json);
  } catch {
    return text;
  }
};

export function publish(options) {
  const app = resolve(options.app);
  const config = options.config;
  const log = options.log ?? ((line) => console.log(line));
  const mirror = resolve(expand(options.mirror ?? config.mirror));
  const exclude = config.exclude ?? []; // never published and never written to the app folder
  const vendored = (config.vendor ?? []).map((v) => v.name);
  const env = { ...process.env, ...(options.env ?? {}) };
  if (config.sshKey) env.GIT_SSH_COMMAND = `ssh -i ${expand(config.sshKey)} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;

  const run = (cwd, args, extra = {}) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 29, stdio: ["pipe", "pipe", "pipe"], ...extra });
  const attempt = (cwd, args) => spawnSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 1 << 29 });

  if (!existsSync(join(mirror, ".git"))) {
    mkdirSync(dirname(mirror), { recursive: true });
    run(dirname(mirror), ["clone", "-q", config.remote, mirror]);
  }
  run(mirror, ["fetch", "-q", "--prune", "origin"]);
  run(mirror, ["worktree", "prune"]);
  const stateFile = join(mirror, ".git", "adaptive-published");
  const isAncestor = (a, b) => attempt(mirror, ["merge-base", "--is-ancestor", a, b]).status === 0;

  const tree = (rev) => {
    const map = new Map();
    for (const line of run(mirror, ["ls-tree", "-r", "-z", "--full-tree", rev]).split("\0")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      const [mode, type, sha] = line.slice(0, tab).split(" ");
      if (type === "blob") map.set(line.slice(tab + 1), { sha, mode });
    }
    return map;
  };

  let files = walk(app).filter((path) => !matches(path, exclude) && !matches(path, vendored.map((n) => `packages/${n}`)));
  const main = tree("origin/main");
  const ignored = ignoredByGit(mirror, env, files.filter((p) => !main.has(p)));
  files = files.filter((path) => main.has(path) || !ignored.has(path));
  const appText = new Map();
  const read = (path) => {
    let bytes = readFileSync(join(app, path));
    if (path === "package.json") bytes = Buffer.from(toRepoPaths(bytes.toString("utf8")));
    appText.set(path, bytes);
    return bytes;
  };
  const hash = (bytes) => run(mirror, ["hash-object", "--stdin"], { input: bytes }).trim();
  const appIds = new Map(files.map((path) => [path, hash(read(path))]));

  // The commit the app folder was last level with.
  let base = options.base;
  if (!base && existsSync(stateFile)) {
    const saved = readFileSync(stateFile, "utf8").trim();
    if (saved && isAncestor(saved, "origin/main")) base = saved;
  }
  if (!base) {
    // First run: the main commit closest to the folder. On a tie take the oldest, because a base
    // that is too new would make missing work look like a deliberate removal.
    let best = Infinity;
    for (const commit of run(mirror, ["rev-list", "--first-parent", "-n", "300", "origin/main"]).split("\n").filter(Boolean)) {
      const at = tree(commit);
      let distance = 0;
      for (const [path, id] of appIds) if (!GENERATED.has(path) && at.get(path)?.sha !== id) distance += 1;
      for (const path of at.keys()) if (!appIds.has(path) && !matches(path, exclude) && !path.startsWith("packages/")) distance += 1;
      if (distance <= best) { best = distance; base = commit; }
    }
    log(`First run: the folder is closest to main commit ${base.slice(0, 9)} (${best} files differ).`);
  }
  base = run(mirror, ["rev-parse", "--verify", `${base}^{commit}`]).trim();

  const scratch = mkdtempSync(join(tmpdir(), "publish-"));
  const work = join(scratch, "tree");
  run(mirror, ["worktree", "add", "-q", "--detach", work, base]);
  const id = ["-c", `user.name=${config.authorName}`, "-c", `user.email=${config.authorEmail}`];
  try {
    const at = tree(base);
    const changed = [];
    const deleted = [];
    const put = (path, bytes, mode) => {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), bytes);
      if (mode !== undefined) chmodSync(join(work, path), mode);
      changed.push(path);
    };
    for (const [path, sha] of appIds) {
      // GitHub's .gitignore is what keeps secrets and databases out, so a local copy never replaces it.
      if (GENERATED.has(path) || (path === ".gitignore" && at.has(path)) || at.get(path)?.sha === sha) continue;
      if (path === "package.json" && at.has(path) &&
          withoutVersion(appText.get(path).toString()) === withoutVersion(run(mirror, ["cat-file", "blob", at.get(path).sha]))) continue;
      put(path, appText.get(path), statSync(join(app, path)).mode & 0o111 ? 0o755 : 0o644);
    }
    for (const path of at.keys()) {
      // Files that only live on GitHub (workflows, registry manifests, vendored packages) stay.
      if (path.startsWith(".github/") || path === ".gitignore" || path === ".env.example") continue;
      if (matches(path, exclude) || GENERATED.has(path) || path.startsWith("packages/")) continue;
      if (appIds.has(path) || existsSync(join(app, path))) continue;
      rmSync(join(work, path), { force: true });
      deleted.push(path);
    }
    for (const item of config.vendor ?? []) {
      const own = join(app, "packages", item.name);
      const from = item.preferAppIf && existsSync(join(own, item.preferAppIf)) ? own : expand(item.from);
      if (!existsSync(from)) continue;
      for (const rel of walk(from)) {
        const path = `packages/${item.name}/${rel}`;
        const bytes = readFileSync(join(from, rel));
        if (at.get(path)?.sha !== hash(bytes)) put(path, bytes);
      }
    }

    const stale = [];
    // A file going back to an older version usually means the folder is stale, not that someone
    // meant to undo a merged change.
    const old = changed.filter((path) => at.has(path));
    if (old.length) {
      const seen = new Map();
      let path;
      for (const line of run(mirror, ["log", "--raw", "--no-renames", "--no-abbrev", "--format=", "-m", base, "--", ...old]).split("\n")) {
        const hit = line.match(/^:\d+ \d+ ([0-9a-f]{40}) ([0-9a-f]{40}) \w+\t(.+)$/);
        if (!hit) continue;
        path = hit[3];
        if (!seen.has(path)) seen.set(path, new Set());
        seen.get(path).add(hit[1]);
      }
      if (!options.allowRevert) stale.push(...old.filter((p) => seen.get(p)?.has(hash(readFileSync(join(work, p))))));
      for (const p of stale) {
        run(work, ["checkout", "-q", base, "--", p]);
        changed.splice(changed.indexOf(p), 1);
      }
      if (stale.length) {
        log(`Kept GitHub's version of ${stale.length} file(s): the app folder holds an OLDER copy, so publishing it would undo merged work.\n  ${stale.join("\n  ")}\nIf you meant to undo that work, run again with --allow-revert.`);
      }
    }
    if (deleted.length > MASS_DELETE && !options.allowMassDelete) {
      throw new Refused(`${deleted.length} files would be deleted from GitHub (first: ${deleted.slice(0, 5).join(", ")}). If intended, run again with --allow-mass-delete.`);
    }
    for (const path of changed) {
      if (/\.test\.[cm]?[jt]sx?$/.test(path)) continue;
      if (SECRET.test(readFileSync(join(work, path), "utf8"))) throw new Refused(`Secret-like text in ${path}. Nothing was pushed.`);
    }
    if (changed.includes("package.json") && existsSync(join(work, "package-lock.json"))) {
      const npm = spawnSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: work, env, encoding: "utf8" });
      if (npm.status !== 0) log("Warning: package-lock.json could not be refreshed; CI may ask for it.");
    }

    log(`Changed in the app folder since ${base.slice(0, 9)}: ${changed.length} files, ${deleted.length} deleted.`);
    for (const path of [...changed, ...deleted.map((p) => `${p} (deleted)`)].slice(0, 40)) log(`  ${path}`);
    if (options.dryRun) return { status: "dry-run", changed, deleted, base, code: 0 };

    run(work, ["add", "-A"]);
    const dirty = attempt(work, ["diff", "--cached", "--quiet"]).status !== 0;
    if (dirty) run(work, [...id, "commit", "-q", "-m", options.message ?? "Update from Adaptive"]);
    const snapshot = run(work, ["rev-parse", "HEAD"]).trim();
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const toBranch = (reason) => {
      const branch = `adaptive/publish-${stamp}`;
      run(work, ["push", "-q", "origin", `${snapshot}:refs/heads/${branch}`]);
      log(`${reason}\nYour work is safe on GitHub branch ${branch}. Open a pull request from it; main is unchanged.`);
      return { status: "branch", branch, changed, deleted, base, code: 2 };
    };

    if (dirty && options.branchOnly) return toBranch("Branch only, as asked.");
    let pushed = !dirty;
    for (let round = 0; round < 3; round += 1) {
      run(work, ["fetch", "-q", "origin"]);
      const merge = attempt(work, [...id, "merge", "-q", "--no-edit", "origin/main"]);
      if (merge.status !== 0) {
        const clash = attempt(work, ["diff", "--name-only", "--diff-filter=U"]).stdout.trim();
        attempt(work, ["merge", "--abort"]);
        if (!dirty) throw new Refused(`Could not merge main: ${merge.stderr}`);
        return toBranch(`Someone else changed the same lines:\n  ${clash.split("\n").join("\n  ")}`);
      }
      if (!dirty) break;
      // Checked on every round: if main moved, this is different code.
      for (const check of config.checks ?? []) {
        // The scratch copy has no installed packages, so it borrows the app folder's.
        for (const dir of ["node_modules", "generated"]) {
          if (existsSync(join(app, dir)) && !existsSync(join(work, dir))) symlinkSync(join(app, dir), join(work, dir), "dir");
        }
        const result = spawnSync(check, { cwd: work, env, shell: true, encoding: "utf8", maxBuffer: 1 << 29 });
        if (result.status !== 0) return toBranch(`Check failed on the merged code: ${check}\n${result.stdout}${result.stderr}`);
      }
      const push = attempt(work, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
      if (push.status === 0) { pushed = true; break; }
    }
    if (!pushed) return toBranch("GitHub did not accept a push to main (it moved again, or it is protected).");
    const head = run(work, ["rev-parse", "HEAD"]).trim();
    if (dirty) log(`Merged into main: ${head.slice(0, 9)}.`);
    else log("Nothing new in the app folder to publish.");
    writeFileSync(stateFile, `${snapshot}\n`);
    if (!options.sync) return { status: "published", head, changed, deleted, stale, base, code: 0 };

    // Bring everyone else's work into the app folder. A file edited since the snapshot is left alone.
    const written = [];
    const skipped = [];
    const before = tree(snapshot);
    const after = tree(head);
    const protectedPath = (path) => matches(path, exclude) || matches(path, vendored.map((n) => `packages/${n}`)) || path.startsWith(".github/");
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(path)?.sha === after.get(path)?.sha || protectedPath(path)) continue;
      const target = join(app, path);
      const current = existsSync(target) ? readFileSync(target) : null;
      const comparable = current && path === "package.json" ? Buffer.from(toRepoPaths(current.toString("utf8"))) : current;
      const currentId = comparable ? hash(comparable) : undefined;
      const same = currentId === before.get(path)?.sha ||
        (path === "package.json" && comparable && before.has(path) &&
          withoutVersion(comparable.toString()) === withoutVersion(run(mirror, ["cat-file", "blob", before.get(path).sha]))) ||
        (GENERATED.has(path));
      if (!same) { skipped.push(path); continue; }
      if (!after.has(path)) { rmSync(target, { force: true }); written.push(path); continue; }
      let bytes = execFileSync("git", ["cat-file", "blob", after.get(path).sha], { cwd: mirror, env, maxBuffer: 1 << 29 });
      if (path === "package.json") {
        const shared = current?.toString("utf8").includes("../shared/");
        const next = JSON.parse(shared ? toAppPaths(bytes.toString("utf8"), vendored) : bytes.toString("utf8"));
        if (current) next.version = JSON.parse(current.toString("utf8")).version ?? next.version;
        bytes = Buffer.from(`${JSON.stringify(next, null, 2)}\n`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      chmodSync(target, after.get(path).mode === "100755" ? 0o755 : 0o644);
      written.push(path);
    }
    if (!skipped.length) writeFileSync(stateFile, `${head}\n`);
    log(`Brought ${written.length} files from main into the app folder.`);
    if (skipped.length) log(`Left alone because they changed while this ran:\n  ${skipped.join("\n  ")}`);
    if (written.length) log("Now build, check and restart the app so production shows them.");
    return { status: "synced", head, changed, deleted, stale, written, skipped, base, code: 0 };
  } finally {
    attempt(mirror, ["worktree", "remove", "--force", work]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

function ignoredByGit(mirror, env, paths) {
  if (!paths.length) return new Set();
  const out = spawnSync("git", ["check-ignore", "--no-index", "--stdin", "-z"], { cwd: mirror, env, input: paths.join("\0"), encoding: "utf8", maxBuffer: 1 << 29 });
  return new Set((out.stdout || "").split("\0").filter(Boolean));
}

function main(argv) {
  const options = { app: join(dirname(fileURLToPath(import.meta.url)), "..") };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sync") options.sync = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--branch-only") options.branchOnly = true;
    else if (arg === "--allow-revert") options.allowRevert = true;
    else if (arg === "--allow-mass-delete") options.allowMassDelete = true;
    else if (arg === "--base") options.base = argv[(i += 1)];
    else if (arg.startsWith("--")) throw new Refused(`Unknown option ${arg}`);
    else options.message = arg;
  }
  options.config = JSON.parse(readFileSync(join(options.app, "scripts/publish.config.json"), "utf8"));
  return publish(options).code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Refused ? error.message : (error.stderr || error.stack || String(error)));
    process.exit(1);
  }
}
