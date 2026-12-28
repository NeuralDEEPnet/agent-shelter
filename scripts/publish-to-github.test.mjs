// Run: node --test scripts/publish-to-github.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { publish } from "./publish-to-github.mjs";

const env = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();
const write = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const lines = (...l) => `${l.join("\n")}\n`;

function setup(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "pub-test-"));
  const origin = join(root, "origin.git");
  const app = join(root, "app");
  const other = join(root, "other");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, other);
  const start = {
    "page.txt": lines("title", "a", "b", "c", "d", "e", "footer"),
    "old.txt": "old\n",
    "package.json": `${JSON.stringify({ version: "1.0.0", dependencies: { "model-router": "file:./packages/model-router" } }, null, 2)}\n`,
    ".github/workflows/ci.yml": "on: push\n",
    "src/private/offer.ts": "public stub\n",
  };
  for (const [p, t] of Object.entries(start)) write(other, p, t);
  git(other, "add", "-A"); git(other, "commit", "-qm", "start"); git(other, "push", "-q", "origin", "main");
  for (const [p, t] of Object.entries(start)) if (!p.startsWith(".github")) write(app, p, t);
  write(app, "package.json", start["package.json"].replace("file:./packages/", "file:../shared/"));
  write(app, "src/private/offer.ts", "secret business logic\n");
  write(app, ".env", "KEY=1\n");
  const config = { remote: origin, mirror: join(root, "mirror"), authorName: "Adaptive", authorEmail: "a@example.com", exclude: ["src/private"], vendor: [{ name: "model-router", from: join(root, "shared/model-router") }], ...extra };
  const run = (options = {}) => publish({ app, config, env, log: () => {}, message: "from Adaptive", ...options });
  const merged = (path) => { git(other, "pull", "-q"); return existsSync(join(other, path)) ? readFileSync(join(other, path), "utf8") : null; };
  const othersCommit = (path, text) => { git(other, "pull", "-q"); write(other, path, text); git(other, "add", "-A"); git(other, "commit", "-qm", `other: ${path}`); git(other, "push", "-q"); };
  return { root, app, other, run, merged, othersCommit, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("keeps work merged by others and merges the Adaptive change into main", () => {
  const s = setup();
  s.run();
  s.othersCommit("feature.txt", "from Claude\n");
  s.othersCommit("page.txt", lines("title", "a", "b", "c", "d", "e", "footer by Codex"));
  write(s.app, "page.txt", lines("title by Tom", "a", "b", "c", "d", "e", "footer"));
  assert.equal(s.run().code, 0);
  assert.equal(s.merged("feature.txt"), "from Claude\n");
  assert.equal(s.merged("page.txt"), lines("title by Tom", "a", "b", "c", "d", "e", "footer by Codex"));
  assert.equal(s.merged(".github/workflows/ci.yml"), "on: push\n");
  assert.equal(s.merged(".env"), null);
  assert.equal(s.merged("src/private/offer.ts"), "public stub\n");
  assert.match(s.merged("package.json"), /file:\.\/packages\/model-router/);
  s.done();
});

test("a first run against a stale folder does not remove newer work", () => {
  const s = setup();
  s.othersCommit("feature.txt", "from Claude\n");
  s.othersCommit("old.txt", "improved\n");
  write(s.app, "new.txt", "made in Adaptive\n");
  assert.equal(s.run().code, 0);
  assert.equal(s.merged("feature.txt"), "from Claude\n");
  assert.equal(s.merged("old.txt"), "improved\n");
  assert.equal(s.merged("new.txt"), "made in Adaptive\n");
  s.done();
});

test("a clash goes to a branch and leaves main alone", () => {
  const s = setup();
  s.run();
  s.othersCommit("old.txt", "theirs\n");
  write(s.app, "old.txt", "mine\n");
  const result = s.run();
  assert.equal(result.code, 2);
  assert.equal(s.merged("old.txt"), "theirs\n");
  git(s.other, "fetch", "-q");
  assert.equal(git(s.other, "show", `origin/${result.branch}:old.txt`), "mine");
  s.done();
});

test("--sync brings others' work into the app folder and keeps its local paths", () => {
  const s = setup();
  s.run();
  s.othersCommit("feature.txt", "from Claude\n");
  s.othersCommit("package.json", `${JSON.stringify({ version: "1.0.0", dependencies: { "model-router": "file:./packages/model-router", zod: "4.0.0" } }, null, 2)}\n`);
  write(s.app, "new.txt", "made in Adaptive\n");
  const result = s.run({ sync: true });
  assert.deepEqual(result.skipped, []);
  assert.equal(readFileSync(join(s.app, "feature.txt"), "utf8"), "from Claude\n");
  assert.match(readFileSync(join(s.app, "package.json"), "utf8"), /file:\.\.\/shared\/model-router[\s\S]*zod/);
  assert.equal(readFileSync(join(s.app, "src/private/offer.ts"), "utf8"), "secret business logic\n");
  assert.equal(readFileSync(join(s.app, ".env"), "utf8"), "KEY=1\n");
  assert.equal(s.run().changed.length, 0);
  s.done();
});

test("a real deletion is published", () => {
  const s = setup();
  s.run();
  rmSync(join(s.app, "old.txt"));
  s.run();
  assert.equal(s.merged("old.txt"), null);
  s.done();
});

test("an older copy in the folder does not undo merged work, and the rest is still published", () => {
  const s = setup();
  s.othersCommit("old.txt", "improved\n");
  write(s.app, "old.txt", "improved\n");
  s.run();
  write(s.app, "old.txt", "old\n");
  write(s.app, "new.txt", "x\n");
  assert.deepEqual(s.run().stale, ["old.txt"]);
  assert.equal(s.merged("old.txt"), "improved\n");
  assert.equal(s.merged("new.txt"), "x\n");
  assert.equal(s.run({ allowRevert: true }).code, 0);
  assert.equal(s.merged("old.txt"), "old\n");
  s.done();
});

test("refuses secrets", () => {
  const s = setup();
  s.run();
  write(s.app, "leak.ts", `const k = "sk_live_${"a1".repeat(12)}";\n`);
  assert.throws(() => s.run(), /Secret-like/);
  assert.equal(s.merged("leak.ts"), null);
  s.done();
});

test("a failing check keeps the change off main", () => {
  const s = setup({ checks: ["exit 1"] });
  write(s.app, "new.txt", "x\n");
  assert.equal(s.run().code, 2);
  assert.equal(s.merged("new.txt"), null);
  s.done();
});

test("checks run against the app folder's installed packages", () => {
  const s = setup({ checks: ["test -f node_modules/dep/ok"] });
  write(s.app, "node_modules/dep/ok", "");
  write(s.app, "new.txt", "x\n");
  assert.equal(s.run().code, 0);
  assert.equal(s.merged("new.txt"), "x\n");
  assert.equal(s.merged("node_modules/dep/ok"), null);
  s.done();
});

test("--sync replaces a stale copy with main's version", () => {
  const s = setup();
  s.run();
  s.othersCommit("old.txt", "improved\n");
  s.run({ sync: true });
  write(s.app, "old.txt", "old\n");
  const result = s.run({ sync: true });
  assert.deepEqual(result.written, ["old.txt"]);
  assert.equal(readFileSync(join(s.app, "old.txt"), "utf8"), "improved\n");
  s.done();
});

test("refuses a new secret in a test file, but not one GitHub already has", () => {
  const s = setup();
  const fixture = `const k = "sk_live_${"a1".repeat(12)}";\n`;
  s.othersCommit("fixture.test.ts", fixture);
  write(s.app, "fixture.test.ts", fixture);
  s.run();
  write(s.app, "fixture.test.ts", `${fixture}// edited\n`);
  assert.equal(s.run().code, 0);
  write(s.app, "leak.test.ts", `const k = "sk_live_${"b2".repeat(12)}";\n`);
  assert.throws(() => s.run(), /Secret-like/);
  assert.equal(s.merged("leak.test.ts"), null);
  s.done();
});

test("a first run does not delete on a guessed starting point", () => {
  const s = setup();
  rmSync(join(s.app, "old.txt"));
  assert.throws(() => s.run(), /--base/);
  assert.equal(s.merged("old.txt"), "old\n");
  assert.equal(s.run({ base: "HEAD" }).code, 0);
  assert.equal(s.merged("old.txt"), null);
  s.done();
});

test("a file can become a folder and a folder a file", () => {
  const s = setup();
  s.othersCommit("dir/inner.txt", "i\n");
  write(s.app, "dir/inner.txt", "i\n");
  s.run();
  rmSync(join(s.app, "dir"), { recursive: true });
  write(s.app, "dir", "now a file\n");
  rmSync(join(s.app, "old.txt"));
  write(s.app, "old.txt/part.txt", "now a folder\n");
  assert.equal(s.run().code, 0);
  assert.equal(s.merged("dir"), "now a file\n");
  assert.equal(s.merged("old.txt/part.txt"), "now a folder\n");
  s.done();
});

test("a changed vendored manifest refreshes the lockfile", () => {
  const s = setup();
  s.othersCommit("package-lock.json", "{}\n");
  s.othersCommit("feature.txt", "f\n");
  write(s.app, "feature.txt", "f\n");
  s.run();
  write(s.root, "shared/model-router/package.json", `${JSON.stringify({ name: "model-router", version: "1.0.0" })}\n`);
  const messages = [];
  s.run({ log: (line) => messages.push(line) });
  assert.deepEqual(messages.filter((m) => m.startsWith("Warning")), []);
  assert.notEqual(s.merged("package-lock.json"), "{}\n");
  s.done();
});

test("publishes a mode change and a file removed from a vendored package", () => {
  const s = setup();
  write(s.root, "shared/model-router/a.js", "a\n");
  write(s.root, "shared/model-router/gone.js", "g\n");
  s.run();
  rmSync(join(s.root, "shared/model-router/gone.js"));
  chmodSync(join(s.app, "old.txt"), 0o755);
  s.run();
  assert.equal(s.merged("packages/model-router/gone.js"), null);
  assert.equal(s.merged("packages/model-router/a.js"), "a\n");
  assert.match(git(s.other, "ls-files", "-s", "old.txt"), /^100755/);
  s.done();
});

test("--sync does not move the starting point past vendored code it does not write", () => {
  const s = setup();
  write(s.root, "shared/model-router/a.js", lines("top", "1", "2", "3", "4", "5", "end"));
  s.run();
  s.othersCommit("packages/model-router/a.js", lines("top", "1", "2", "3", "4", "5", "end by Codex"));
  s.run({ sync: true });
  write(s.root, "shared/model-router/a.js", lines("top by Tom", "1", "2", "3", "4", "5", "end"));
  s.run();
  assert.equal(s.merged("packages/model-router/a.js"), lines("top by Tom", "1", "2", "3", "4", "5", "end by Codex"));
  s.done();
});

test("refuses the key formats the old push scripts refused", () => {
  const s = setup();
  s.run();
  for (const key of [`AQ.${"a.".repeat(12)}`, `ndnstand_${"a1".repeat(12)}`, `M${"a".repeat(23)}.${"b".repeat(6)}.${"c".repeat(27)}`]) {
    write(s.app, "leak.ts", `const k = "${key}";\n`);
    assert.throws(() => s.run(), /Secret-like/);
  }
  s.done();
});
