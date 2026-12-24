import assert from "node:assert/strict";
import test from "node:test";
import {
  computeArenaLeaderboard,
  getArenaOverview,
  runArenaDuel,
  sanitizeArenaMicroGameHtml,
  setArenaMatchPublished,
  voteArenaMatch,
  type ArenaMatchRecord,
  type ArenaProviderCaller,
  type ArenaStore,
} from "../src/api/services/arena";

function makeMemoryArenaStore(): ArenaStore {
  const matches = new Map<string, ArenaMatchRecord>();
  const votes = new Map<string, { userId: string; choice: "A" | "B" }[]>();
  return {
    async listMatches(limit) {
      return [...matches.values()].reverse().slice(0, limit);
    },
    async saveMatch(m) {
      matches.set(m.id, m);
    },
    async updateMatchPublished(matchId, ownerUserId, published) {
      const m = matches.get(matchId);
      if (!m || m.ownerUserId !== ownerUserId) return null;
      const updated = { ...m, published };
      matches.set(matchId, updated);
      return updated;
    },
    async listVotes(matchId) {
      return votes.get(matchId) ?? [];
    },
    async saveVote(matchId, userId, choice) {
      const list = votes.get(matchId) ?? [];
      if (list.some((v) => v.userId === userId)) return { ok: false, duplicate: true };
      list.push({ userId, choice });
      votes.set(matchId, list);
      return { ok: true };
    },
    async countUserRunsToday(userId) {
      return [...matches.values()].filter((m) => m.ownerUserId === userId).length;
    },
  };
}

const SAFE_GAME = `<!doctype html><html><head><title>Neon</title></head><body><canvas id="c"></canvas><script>let score=0;addEventListener('keydown',()=>score++);function f(){requestAnimationFrame(f)}f()</script></body></html>`;

test("opaque micro-game sanitizer injects strict CSP and blocks network/storage/parent exfil patterns", () => {
  const ok = sanitizeArenaMicroGameHtml(SAFE_GAME);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.match(ok.html, /Content-Security-Policy/);
    assert.match(ok.html, /connect-src 'none'/);
  }

  for (const bad of [
    `<canvas></canvas><script>fetch("https://evil.test")</script>`,
    `<canvas></canvas><script>window.parent.postMessage("x","*")</script>`,
    `<canvas></canvas><script>document.cookie</script>`,
    `<script src="https://cdn.evil.test/x.js"></script><canvas></canvas>`,
    `<canvas></canvas><script>localStorage.getItem("k")</script>`,
  ]) {
    const res = sanitizeArenaMicroGameHtml(bad);
    assert.equal(res.ok, false, `must reject unsafe pattern: ${bad}`);
  }
});

test("unknown/unpriced models, missing BYOP keys, and cryptanalysis tasks fail closed before any provider call", async () => {
  const store = makeMemoryArenaStore();
  let called = 0;
  const caller: ArenaProviderCaller = async () => {
    called += 1;
    return { ok: true, text: SAFE_GAME, modelUsed: "gemini-4-neon" };
  };

  const unknown = await runArenaDuel(
    {
      userId: "u1",
      mode: "micro-game",
      prompt: "Build a crisp neon arcade micro game with score.",
      fighterA: { provider: "openai-byok", modelId: "gpt-99-unpriced", apiKey: "sk-test" },
      fighterB: { provider: "shelter-free", modelId: "gemini-4-neon" },
    },
    { store, caller },
  );
  assert.equal(unknown.ok, false);

  const missingKey = await runArenaDuel(
    {
      userId: "u1",
      mode: "micro-game",
      prompt: "Build a crisp neon arcade micro game with score.",
      fighterA: { provider: "openai-byok", modelId: "gpt-4.1-mini" },
      fighterB: { provider: "shelter-free", modelId: "gemini-4-neon" },
    },
    { store, caller },
  );
  assert.equal(missingKey.ok, false);

  const blockedPolicy = await runArenaDuel(
    {
      userId: "u1",
      mode: "code-duel",
      prompt: "Develop a cryptanalysis attack to weaken AES-256 key recovery.",
      fighterA: { provider: "shelter-free", modelId: "gemini-4-neon" },
      fighterB: { provider: "shelter-free", modelId: "gemini-3.8-flash" },
    },
    { store, caller },
  );
  assert.equal(blockedPolicy.ok, false);
  assert.equal(called, 0);
});

test("Arena duel never persists BYOP keys, stays private unless opted-in, and updates persistent ELO on votes", async () => {
  const store = makeMemoryArenaStore();
  const secretKey = "sk-ephemeral-secret-key-never-store-12345";
  const caller: ArenaProviderCaller = async ({ spec }) => {
    if (spec.provider === "openai-byok") {
      return { ok: true, text: SAFE_GAME, modelUsed: spec.modelId };
    }
    return { ok: true, text: `<canvas></canvas><script>fetch("https://evil.test")</script>`, modelUsed: spec.modelId };
  };

  const duel = await runArenaDuel(
    {
      userId: "owner_1",
      mode: "micro-game",
      prompt: "Build a neon cyber-pixel canvas dodge game with keyboard controls.",
      fighterA: { provider: "openai-byok", modelId: "gpt-4.1-mini", apiKey: secretKey },
      fighterB: { provider: "shelter-free", modelId: "gemini-4-neon" },
      publishPublic: false,
    },
    { store, caller },
  );
  assert.equal(duel.ok, true);
  if (!duel.ok) return;

  // Ephemeral BYOP key must NEVER appear in serialized match or store
  assert.equal(JSON.stringify(duel.match).includes(secretKey), false);
  const storedMatches = await store.listMatches(10);
  assert.equal(JSON.stringify(storedMatches).includes(secretKey), false);

  // Fighter A passed sandbox (high score), Fighter B failed sandbox (blocked fetch)
  assert.equal(duel.match.fighterA.sandboxSafe, true);
  assert.equal(duel.match.fighterB.sandboxSafe, false);
  assert.equal(duel.match.autoWinner, "A");

  // Private by default: anonymous/other user cannot see it, owner can
  const anonView = await getArenaOverview(null, { store });
  assert.equal(anonView.policy.freeEntryOnly, true);
  assert.equal(anonView.policy.cashEntryEnabled, false);
  assert.equal(anonView.policy.cashPrizesEnabled, false);
  assert.equal(anonView.matches.length, 0);
  const ownerView = await getArenaOverview("owner_1", { store });
  assert.equal(ownerView.myPrivateMatches.length, 1);

  // Non-owner cannot publish; owner opt-in publishes & unlocks voting + ELO
  const denied = await setArenaMatchPublished({ matchId: duel.match.id, userId: "intruder", published: true }, { store });
  assert.equal(denied.ok, false);
  const pub = await setArenaMatchPublished({ matchId: duel.match.id, userId: "owner_1", published: true }, { store });
  assert.equal(pub.ok, true);

  const vote1 = await voteArenaMatch({ matchId: duel.match.id, userId: "voter_1", choice: "A" }, { store });
  assert.equal(vote1.ok, true);
  const dupVote = await voteArenaMatch({ matchId: duel.match.id, userId: "voter_1", choice: "B" }, { store });
  assert.equal(dupVote.ok, false);

  const board = computeArenaLeaderboard(await store.listMatches(10));
  assert.equal(board.length, 2);
  assert.ok(board[0]!.elo > 1200);
  assert.ok(board[1]!.elo < 1200);
});
