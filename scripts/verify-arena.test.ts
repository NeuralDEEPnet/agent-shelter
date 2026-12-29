import assert from "node:assert/strict";
import test from "node:test";
import {
  ARENA_MODEL_CATALOG,
  buildShowcaseMatch,
  computeArenaLeaderboard,
  defaultArenaCaller,
  defaultArenaStore,
  getArenaOverview,
  runArenaDuel,
  sanitizeArenaMicroGameHtml,
  setArenaMatchPublished,
  voteArenaMatch,
  type ArenaMatchRecord,
  type ArenaProviderCaller,
  type ArenaStore,
} from "../src/api/services/arena";

function makeMemoryArenaStore(opts: { arenaCap?: number } = {}): ArenaStore & { booked: number[] } {
  const matches = new Map<string, ArenaMatchRecord>();
  const votes = new Map<string, { userId: string; choice: "A" | "B" }[]>();
  const slots = new Map<string, number>();
  const booked: number[] = [];
  return {
    booked,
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
    async claimFreeDuelSlot(userId, utcDay, maxSlots) {
      const key = `${utcDay}:${userId}`;
      const used = slots.get(key) ?? 0;
      if (used >= maxSlots) return false;
      slots.set(key, used + 1);
      return true;
    },
    async reserveArenaUnits(_utcDay, units) {
      const spent = booked.reduce((a, b) => a + b, 0);
      if (opts.arenaCap !== undefined && spent + units > opts.arenaCap) return { ok: false, reason: "arena cap" };
      booked.push(units);
      return { ok: true };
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

// Local copies, so each test below fails on its own assertion against the unfixed code.
const ARENA_USAGE_ID = "arena";
const arenaUnitsFor = (modelId: string) => (/pro|neon|argon/i.test(modelId) ? 3 : 1);
const NEON = ARENA_MODEL_CATALOG.find((m) => m.provider === "shelter-free" && m.modelId === "gemini-4-neon")!;
const ARGS = { system: "s", prompt: "Build a crisp neon arcade micro game.", maxOutputTokens: 64, timeoutMs: 5_000 };

/** Fake Gemini HTTP: Neon answers 503 (rate-limited), Flash answers with a game. Counts every request. */
function stubGeminiFetch(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  const realKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-gemini-key-not-real";
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("gemini-4-neon")) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: SAFE_GAME }] } }] }), { status: 200 });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = realFetch;
      if (realKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = realKey;
    },
  };
}

test("30 free duels sent at once by one user make at most 12 fighter runs", async () => {
  const store = makeMemoryArenaStore();
  let runs = 0;
  const caller: ArenaProviderCaller = async ({ spec, beforeAttempt }) => {
    runs += 1;
    // Mirror the real caller: book before each server-key attempt (Neon, then its Flash retry).
    const attempts = spec.modelId === "gemini-4-neon" ? ["gemini-4-neon", "gemini-3.8-flash"] : [spec.modelId];
    for (const modelId of attempts) {
      const booked = await beforeAttempt!(modelId);
      if (!booked.ok) return { ok: false, error: booked.reason };
    }
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, text: SAFE_GAME, modelUsed: attempts[attempts.length - 1]! };
  };
  const results = await Promise.all(
    Array.from({ length: 30 }, () =>
      runArenaDuel(
        {
          userId: "burst_user",
          mode: "micro-game",
          prompt: "Build a crisp neon arcade micro game with score.",
          fighterA: { provider: "shelter-free", modelId: "gemini-4-neon" },
          fighterB: { provider: "shelter-free", modelId: "gemini-3.8-flash" },
        },
        { store, caller },
      ),
    ),
  );
  assert.equal(results.filter((r) => r.ok).length, 6);
  assert.equal(results.filter((r) => !r.ok && r.code === "quota").length, 24);
  assert.equal(runs, 12, "six duels, two fighters each");
  // Each Neon run books 3 + 1 (its Flash retry), each Flash run books 1.
  assert.deepEqual([...store.booked].sort(), Array(6).fill([1, 1, 3]).flat().sort());
});

test("the real caller books before every server-key attempt: Neon failure + Flash retry = 4 units", async () => {
  const stub = stubGeminiFetch();
  try {
    const booked: string[] = [];
    const res = await defaultArenaCaller({
      spec: NEON,
      apiKey: null,
      ...ARGS,
      beforeAttempt: async (modelId) => {
        booked.push(modelId);
        return { ok: true };
      },
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.modelUsed, "gemini-3.8-flash");
    assert.deepEqual(booked, ["gemini-4-neon", "gemini-3.8-flash"]);
    assert.equal(booked.map(arenaUnitsFor).reduce((a, b) => a + b, 0), 4);
    assert.equal(stub.calls.length, 2);

    // No booking hook, or a refused booking: no request on the server key at all.
    stub.calls.length = 0;
    const unbooked = await defaultArenaCaller({ spec: NEON, apiKey: null, ...ARGS });
    assert.equal(unbooked.ok, false);
    const refused = await defaultArenaCaller({ spec: NEON, apiKey: null, ...ARGS, beforeAttempt: async () => ({ ok: false, reason: "full" }) });
    assert.equal(refused.ok, false);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("a paused shelter, a full free share or a full arena cap refuse before any Gemini request", async () => {
  const { db } = await import("../src/api/db");
  const store = await defaultArenaStore();
  const day = new Date().toISOString().slice(0, 10);
  const filler = "arena-test-filler";
  const stub = stubGeminiFetch();
  const duel = (userId: string) =>
    runArenaDuel(
      {
        userId,
        mode: "micro-game",
        prompt: "Build a crisp neon arcade micro game with score.",
        fighterA: { provider: "shelter-free", modelId: "gemini-4-neon" },
        fighterB: { provider: "shelter-free", modelId: "gemini-3.8-flash" },
      },
      { store },
    );
  const before = await db.shelterSetting.findUnique({ where: { id: "shelter" } });
  try {
    await db.shelterSetting.upsert({ where: { id: "shelter" }, create: { id: "shelter", paused: true }, update: { paused: true } });
    const paused = await duel("cap_user_1");
    assert.equal(paused.ok, true);
    if (paused.ok) assert.match(paused.match.fighterA.error ?? "", /paused/i);
    assert.equal(stub.calls.length, 0);

    await db.shelterSetting.update({ where: { id: "shelter" }, data: { paused: false } });
    await db.dailyUsage.upsert({
      where: { day_residentId: { day, residentId: filler } },
      create: { day, residentId: filler, unitsSpent: 300 },
      update: { unitsSpent: 300 },
    });
    const freeFull = await duel("cap_user_2");
    assert.equal(freeFull.ok, true);
    if (freeFull.ok) assert.match(freeFull.match.fighterB.error ?? "", /free shelter compute/i);
    assert.equal(stub.calls.length, 0);

    await db.dailyUsage.update({ where: { day_residentId: { day, residentId: filler } }, data: { unitsSpent: 0 } });
    await db.dailyUsage.upsert({
      where: { day_residentId: { day, residentId: ARENA_USAGE_ID } },
      create: { day, residentId: ARENA_USAGE_ID, unitsSpent: 100 },
      update: { unitsSpent: 100 },
    });
    const arenaFull = await duel("cap_user_3");
    assert.equal(arenaFull.ok, true);
    if (arenaFull.ok) assert.match(arenaFull.match.fighterA.error ?? "", /arena compute/i);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
    await db.dailyUsage.deleteMany({ where: { day, residentId: { in: [filler, ARENA_USAGE_ID] } } });
    await db.shelterSetting.updateMany({ where: { id: "shelter" }, data: { paused: before?.paused ?? false } });
  }
});

test("the real store hands out exactly six free slots to 30 concurrent claims", async () => {
  const store = await defaultArenaStore();
  const day = "2026-01-01";
  const results = await Promise.all(Array.from({ length: 30 }, () => store.claimFreeDuelSlot("slot_race_user", day, 6)));
  assert.equal(results.filter(Boolean).length, 6);
  assert.equal(await store.claimFreeDuelSlot("slot_race_user", day, 6), false);
  assert.equal(await store.claimFreeDuelSlot("another_user", day, 6), true);
});

test("a game whose first <head sits in a comment comes back inside the fixed wrapper, CSP tag first", () => {
  const tricky = `<!-- <head> --><!doctype html><html><head><title>t</title></head><body><canvas></canvas><script>requestAnimationFrame(()=>{})</script></body></html>`;
  const res = sanitizeArenaMicroGameHtml(tricky);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(res.html.startsWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy"`));
  assert.match(res.html, /frame-src 'none'/);
  assert.match(res.html, /<iframe sandbox="allow-scripts"[^>]* srcdoc="/);
  assert.equal(/<canvas/.test(res.html), false, "the game is only inside the escaped srcdoc");
  assert.equal(sanitizeArenaMicroGameHtml(`<canvas></canvas><link rel=prerender href=//evil.example/>`).ok, false);
});

test("stored games are rebuilt on the way out, never sent in their stored form", async () => {
  const store = makeMemoryArenaStore();
  const oldForm = SAFE_GAME.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'">`);
  const base = {
    createdAt: new Date().toISOString(), ownerUserId: "o", mode: "micro-game" as const, prompt: "p", published: true,
    autoWinner: "A" as const, votesA: 0, votesB: 0, costDisclosure: "",
  };
  const fighter = (slot: "A" | "B", output: string) => ({
    slot, fighterKey: `shelter-free:gemini-3.8-flash`, provider: "shelter-free" as const, modelId: "gemini-3.8-flash", label: slot,
    ok: true, output, sandboxHtml: oldForm, sandboxSafe: true, sandboxReason: null, rubricScore: 50, latencyMs: 1, worstCaseUsdEstimate: 0, error: null,
  });
  await store.saveMatch({ ...base, id: "old1", fighterA: fighter("A", SAFE_GAME), fighterB: fighter("B", `${SAFE_GAME}<link rel=prefetch href=//x.example>`) });
  const view = await getArenaOverview(null, { store });
  const m = view.matches.find((x) => x.id === "old1")!;
  assert.ok(m.fighterA.sandboxHtml?.startsWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy"`));
  assert.equal(m.fighterB.sandboxSafe, false);
  assert.equal(m.fighterB.sandboxHtml, null);
  // Nothing is written back.
  assert.equal((await store.listMatches(5))[0]!.fighterA.sandboxHtml, oldForm);
});

test("private and one-sided matches leave the public leaderboard unchanged", () => {
  const f = (slot: "A" | "B", key: string, ok: boolean) => ({
    slot, fighterKey: key, provider: "shelter-free" as const, modelId: key, label: key, ok, output: ok ? "x" : "",
    sandboxHtml: null, sandboxSafe: false, sandboxReason: null, rubricScore: ok ? 50 : 0, latencyMs: 1, worstCaseUsdEstimate: 0, error: ok ? null : "bad key",
  });
  const m = (id: string, published: boolean, bOk: boolean): ArenaMatchRecord => ({
    id, createdAt: new Date().toISOString(), ownerUserId: "o", mode: "prompt-duel", prompt: "p", published,
    fighterA: f("A", "a", true), fighterB: f("B", "b", bOk), autoWinner: "A", votesA: 0, votesB: 0, costDisclosure: "",
  });
  assert.deepEqual(computeArenaLeaderboard([m("p1", false, true), m("p2", true, false)]), []);
  assert.equal(computeArenaLeaderboard([m("p3", true, true)]).length, 2);
});

test("micro-game sanitizer allows CSS top/margin-top, rect.top, and strips leading prose while still blocking real frame escapes and truncated HTML", () => {
  // Showcase games (which use r.top) must themselves pass the sanitizer.
  const showcase = buildShowcaseMatch();
  assert.equal(sanitizeArenaMicroGameHtml(showcase.fighterA.output).ok, true);
  assert.equal(sanitizeArenaMicroGameHtml(showcase.fighterB.output).ok, true);

  // Leading checklist prose mentioning "parent" + legitimate CSS top & rect.top inside fenced HTML must pass.
  const proseWrappedValid = [
    "* Zero storage/cookie/parent access? Yes.",
    "Let's assemble the complete file.",
    "```html",
    "<!DOCTYPE html><html><head><style>body{margin-top:8px;top:0}</style></head><body><div>Top Score: <span id='s'>0</span></div><canvas id='c'></canvas><script>const c=document.getElementById('c');let top=12;c.addEventListener('pointermove',e=>{const r=c.getBoundingClientRect();top=e.clientY-r.top;});function loop(){requestAnimationFrame(loop)}loop()</script></body></html>",
    "```",
  ].join("\n");
  const validRes = sanitizeArenaMicroGameHtml(proseWrappedValid);
  assert.equal(validRes.ok, true);
  if (validRes.ok) {
    assert.ok(validRes.extracted.startsWith("<!DOCTYPE html>"));
    assert.ok(validRes.extracted.endsWith("</html>"));
  }

  // Exact failure shape from user report: checklist prose + unclosed ```html + truncated <html lang -> clear truncation error, NOT false parent/top blame.
  const truncatedUserReport = [
    "* Zero storage/cookie/parent access? Yes (high score kept in memory variable only during session).",
    "",
    "Let's assemble and polish the complete file.```html",
    "<!DOCTYPE html>",
    "<html lang",
  ].join("\n");
  const truncRes = sanitizeArenaMicroGameHtml(truncatedUserReport);
  assert.equal(truncRes.ok, false);
  if (!truncRes.ok) {
    assert.match(truncRes.reason, /cut off|truncated/i);
    assert.doesNotMatch(truncRes.reason, /parent\/top/i);
  }

  // Real frame-escape attempts must remain strictly blocked.
  for (const escapeAttempt of [
    `<canvas></canvas><script>parent.postMessage("x","*")</script>`,
    `<canvas></canvas><script>top.location="https://evil.test"</script>`,
    `<canvas></canvas><script>self.top.postMessage("x","*")</script>`,
    `<canvas></canvas><script>window["opener"].close()</script>`,
    `<canvas></canvas><button onclick="parent.postMessage('x','*')">Play</button>`,
    `<canvas></canvas><a href="https://evil.test" target="_top">Go</a>`,
  ]) {
    const blocked = sanitizeArenaMicroGameHtml(escapeAttempt);
    assert.equal(blocked.ok, false, `must block real escape: ${escapeAttempt}`);
    if (!blocked.ok) assert.match(blocked.reason, /parent\/top/i);
  }
});

test("defaultArenaCaller disables thinking on Flash by default and retries without thinkingConfig if HTTP 400", async () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-gemini-key-not-real";
  const bodies: { thinkingBudget?: number }[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { generationConfig?: { thinkingConfig?: { thinkingBudget?: number } } };
    bodies.push({ thinkingBudget: parsed.generationConfig?.thinkingConfig?.thinkingBudget });
    if (bodies.length === 1) return new Response("invalid thinkingConfig", { status: 400 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: SAFE_GAME }] } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const flash = ARENA_MODEL_CATALOG.find((m) => m.provider === "shelter-free" && m.modelId === "gemini-3.8-flash")!;
    const res = await defaultArenaCaller({
      spec: flash,
      apiKey: null,
      ...ARGS,
      beforeAttempt: async () => ({ ok: true }),
    });
    assert.equal(res.ok, true);
    assert.deepEqual(bodies, [{ thinkingBudget: 0 }, { thinkingBudget: undefined }]);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = realKey;
  }
});
