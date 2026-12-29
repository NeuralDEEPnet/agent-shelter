import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { z } from "zod";
import {
  ARENA_MODEL_CATALOG,
  defaultArenaCaller,
  runArenaDuel,
  type ArenaMatchRecord,
  type ArenaStore,
} from "../src/api/services/arena";
import {
  completeStructuredJson,
  completeText,
  completeWithGeminiReasoning,
  completeWithServerOpenRouter,
  modelAvailable,
  OPENROUTER_API_URL,
  OPENROUTER_FREE_CHAIN,
  openRouterModelChain,
  scrubKey,
  serverOpenRouterKey,
} from "../src/api/services/model";

const ORIGINAL_ENV = {
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  OPENROUTER_MODEL: process.env.OPENROUTER_MODEL,
  OPENROUTER_PRO_MODEL: process.env.OPENROUTER_PRO_MODEL,
};

afterEach(() => {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const FAKE_OR_KEY = ["sk", "or", "v1", "test", "openrouter", "key", "1234567890abcdef"].join("-");
const FAKE_GEMINI_KEY = ["AIza", "SyTestGemini", "KeyForFallback1234567890"].join("");

function makeMemoryArenaStore(): ArenaStore & { slotsClaimed: number; unitsBooked: number[] } {
  const matches = new Map<string, ArenaMatchRecord>();
  const state = { slotsClaimed: 0, unitsBooked: [] as number[] };
  return {
    get slotsClaimed() {
      return state.slotsClaimed;
    },
    get unitsBooked() {
      return state.unitsBooked;
    },
    async listMatches(limit) {
      return [...matches.values()].reverse().slice(0, limit);
    },
    async saveMatch(m) {
      matches.set(m.id, m);
    },
    async updateMatchPublished() {
      return null;
    },
    async listVotes() {
      return [];
    },
    async saveVote() {
      return { ok: true };
    },
    async claimFreeDuelSlot() {
      state.slotsClaimed += 1;
      return true;
    },
    async reserveArenaUnits(_utcDay, units) {
      state.unitsBooked.push(units);
      return { ok: true };
    },
  };
}

test("serverOpenRouterKey validates key shape and modelAvailable honors either direct key", () => {
  process.env.GEMINI_API_KEY = "";
  process.env.OPENROUTER_API_KEY = "";
  assert.equal(serverOpenRouterKey(), null);
  assert.equal(modelAvailable(), false);

  process.env.OPENROUTER_API_KEY = "short";
  assert.equal(serverOpenRouterKey(), null);

  process.env.OPENROUTER_API_KEY = "sk-or-v1-has space inside key";
  assert.equal(serverOpenRouterKey(), null);

  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;
  assert.equal(serverOpenRouterKey(), FAKE_OR_KEY);
  assert.equal(modelAvailable(), true);
});

test("openRouterModelChain prepends env overrides while keeping verified :free fallbacks", () => {
  process.env.OPENROUTER_MODEL = "";
  process.env.OPENROUTER_PRO_MODEL = "";
  assert.deepEqual(openRouterModelChain("fast"), [...OPENROUTER_FREE_CHAIN]);

  process.env.OPENROUTER_MODEL = "openai/gpt-4.1-mini";
  process.env.OPENROUTER_PRO_MODEL = "anthropic/claude-sonnet-4";
  assert.equal(openRouterModelChain("fast")[0], "openai/gpt-4.1-mini");
  assert.equal(openRouterModelChain("pro")[0], "anthropic/claude-sonnet-4");
  assert.equal(openRouterModelChain("pro")[1], "openai/gpt-4.1-mini");
});

test("completeText falls back from Gemini 429/503 to direct OpenRouter and works when Gemini key is absent", async () => {
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;
  process.env.OPENROUTER_MODEL = "";

  const seenUrls: string[] = [];
  const answer = await completeText({
    system: "You are Minute.",
    turns: [{ role: "user", content: "Summarize this." }],
    serverFetchImpl: (async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      seenUrls.push(target);
      if (target.includes("generativelanguage.googleapis.com")) {
        return new Response(JSON.stringify({ error: { code: 429, message: "rate limited" } }), { status: 429 });
      }
      assert.equal(target, OPENROUTER_API_URL);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), `Bearer ${FAKE_OR_KEY}`);
      return Response.json({ choices: [{ message: { content: "Fallback OpenRouter answer." } }] });
    }) as typeof fetch,
  });

  assert.equal(answer, "Fallback OpenRouter answer.");
  assert.ok(seenUrls.some((u) => u.includes("generativelanguage.googleapis.com")));
  assert.equal(seenUrls.at(-1), OPENROUTER_API_URL);

  // Also works when GEMINI_API_KEY is unset and only OPENROUTER_API_KEY is configured
  process.env.GEMINI_API_KEY = "";
  const directUrls: string[] = [];
  const directAnswer = await completeText({
    system: "You are Minute.",
    turns: [{ role: "user", content: "Ping" }],
    serverFetchImpl: (async (url: string | URL) => {
      directUrls.push(String(url));
      return Response.json({ choices: [{ message: { content: "Direct OpenRouter answer." } }] });
    }) as typeof fetch,
  });
  assert.equal(directAnswer, "Direct OpenRouter answer.");
  assert.deepEqual(directUrls, [OPENROUTER_API_URL]);
});

test("completeText with caller byoGeminiKey fails closed and NEVER falls back to OpenRouter", async () => {
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;

  let openRouterCalls = 0;
  await assert.rejects(
    () =>
      completeText({
        system: "Test",
        turns: [{ role: "user", content: "Hello" }],
        byoGeminiKey: ["AIza", "SyCallerByoKey1234567890abcdef"].join(""),
        byoFetchImpl: (async () => new Response("rate limited", { status: 429 })) as typeof fetch,
        serverFetchImpl: (async () => {
          openRouterCalls += 1;
          return Response.json({ choices: [{ message: { content: "forbidden fallback" } }] });
        }) as typeof fetch,
      }),
    /Nothing fell back to Shelter stipend or platform credits/,
  );
  assert.equal(openRouterCalls, 0);
});

test("completeStructuredJson falls back to OpenRouter and parses fenced JSON cleanly", async () => {
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;
  process.env.OPENROUTER_MODEL = "";

  const schema = z.object({ score: z.number(), note: z.string() });
  const parsed = await completeStructuredJson({
    system: "Grade this.",
    user: "Sample input",
    schema,
    schemaHint: '{"score": 0-10, "note": "string"}',
    serverFetchImpl: (async (url: string | URL) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return new Response("upstream down", { status: 503 });
      }
      return Response.json({
        choices: [{ message: { content: '```json\n{"score": 9, "note": "Solid."}\n```' } }],
      });
    }) as typeof fetch,
  });
  assert.deepEqual(parsed, { score: 9, note: "Solid." });
});

test("completeWithGeminiReasoning falls back to OpenRouter in server mode, respects beforeProviderCall, and keeps apiKey: null fail-closed", async () => {
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;
  process.env.OPENROUTER_MODEL = "";

  // Explicit apiKey: null must stay fail-closed with zero fetches even when OPENROUTER_API_KEY is set
  let nullFetches = 0;
  await assert.rejects(
    () =>
      completeWithGeminiReasoning({
        system: "test",
        turns: [{ role: "user", content: "hi" }],
        apiKey: null,
        fetchImpl: (async () => {
          nullFetches += 1;
          throw new Error("forbidden");
        }) as typeof fetch,
      }),
    /No platform credits/,
  );
  assert.equal(nullFetches, 0);

  // Server mode: Gemini 503 across chain -> falls back to OpenRouter, reserving BEFORE every attempt
  const reservedModels: string[] = [];
  let orAttempts = 0;
  const out = await completeWithGeminiReasoning({
    system: "Solve concisely.",
    turns: [{ role: "user", content: "2+2?" }],
    beforeProviderCall: async (model) => {
      reservedModels.push(model);
    },
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return new Response("down", { status: 503 });
      }
      orAttempts += 1;
      const body = JSON.parse(String(init?.body)) as { model: string };
      if (orAttempts === 1) {
        return new Response("rate limited", { status: 429 });
      }
      return Response.json({ choices: [{ message: { content: `Answer from ${body.model}` } }] });
    }) as typeof fetch,
  });

  assert.equal(orAttempts, 2);
  assert.equal(out.model, OPENROUTER_FREE_CHAIN[1]);
  assert.equal(out.text, `Answer from ${OPENROUTER_FREE_CHAIN[1]}`);
  assert.deepEqual(out.citations, []);
  assert.ok(reservedModels.includes(OPENROUTER_FREE_CHAIN[0]!));
  assert.ok(reservedModels.includes(OPENROUTER_FREE_CHAIN[1]!));

  // Reservation failure stops OpenRouter immediately with zero fetches
  let blockedFetches = 0;
  await assert.rejects(
    () =>
      completeWithServerOpenRouter({
        apiKey: FAKE_OR_KEY,
        system: "test",
        turns: [{ role: "user", content: "hi" }],
        beforeProviderCall: async () => {
          throw new Error("budget exhausted");
        },
        fetchImpl: (async () => {
          blockedFetches += 1;
          throw new Error("must not call network");
        }) as typeof fetch,
      }),
    /budget exhausted/,
  );
  assert.equal(blockedFetches, 0);
});

test("OpenRouter key scrubbing redacts sk-or-v1 tokens from errors and outputs, and 401 stops immediately", async () => {
  assert.equal(scrubKey(`leaked ${FAKE_OR_KEY} here`), "leaked [redacted] here");

  let calls = 0;
  await assert.rejects(
    () =>
      completeWithServerOpenRouter({
        apiKey: FAKE_OR_KEY,
        system: "test",
        turns: [{ role: "user", content: "hi" }],
        fetchImpl: (async () => {
          calls += 1;
          return new Response(`Invalid token ${FAKE_OR_KEY}`, { status: 401 });
        }) as typeof fetch,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message.includes(FAKE_OR_KEY), false);
      const detail = (err as { detail?: string }).detail ?? "";
      assert.equal(detail.includes(FAKE_OR_KEY), false);
      return true;
    },
  );
  assert.equal(calls, 1, "401 must stop immediately without retrying remaining models");

  const sanitized = await completeWithServerOpenRouter({
    apiKey: FAKE_OR_KEY,
    system: "test",
    turns: [{ role: "user", content: "hi" }],
    fetchImpl: (async () =>
      Response.json({
        choices: [{ message: { content: `Here is ${FAKE_OR_KEY}` } }],
      })) as typeof fetch,
  });
  assert.equal(sanitized.text.includes(FAKE_OR_KEY), false);
  assert.equal(sanitized.text, "Here is [redacted]");
});

test("Arena shelter-openrouter fighters claim free slot, book compute before fetch, and call OpenRouter with server key", async () => {
  process.env.OPENROUTER_API_KEY = FAKE_OR_KEY;
  const openRouterFreeFighters = ARENA_MODEL_CATALOG.filter((m) => m.provider === "shelter-openrouter");
  assert.equal(openRouterFreeFighters.length, 3);
  for (const f of openRouterFreeFighters) {
    assert.equal(f.requiresKey, false);
    assert.equal(f.worstCaseUsdPerTurn, 0);
  }

  const specA = openRouterFreeFighters[0]!;
  const specB = openRouterFreeFighters[1]!;

  // defaultArenaCaller refuses without beforeAttempt booking hook
  const unbooked = await defaultArenaCaller({
    spec: specA,
    apiKey: null,
    system: "s",
    prompt: "p",
    maxOutputTokens: 128,
    timeoutMs: 5_000,
  });
  assert.equal(unbooked.ok, false);

  // Full duel through defaultArenaCaller with mocked fetch
  const originalFetch = globalThis.fetch;
  const fetchCalls: { url: string; model: string; auth: string | null }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    const headers = new Headers(init?.headers);
    fetchCalls.push({ url: String(url), model: body.model, auth: headers.get("authorization") });
    return Response.json({
      choices: [
        {
          message: {
            content: `1. Concrete step for ${body.model}\n- Tradeoff: verify metrics cleanly. ${FAKE_OR_KEY}`,
          },
        },
      ],
    });
  }) as typeof fetch;

  try {
    const store = makeMemoryArenaStore();
    const res = await runArenaDuel(
      {
        userId: "arena-openrouter-user",
        mode: "prompt-duel",
        prompt: "Compare two lightweight caching strategies for an API gateway with tradeoffs.",
        fighterA: { provider: "shelter-openrouter", modelId: specA.modelId },
        fighterB: { provider: "shelter-openrouter", modelId: specB.modelId },
      },
      { store, caller: defaultArenaCaller },
    );

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(store.slotsClaimed, 1);
    assert.deepEqual(store.unitsBooked, [1, 1]);
    assert.equal(fetchCalls.length, 2);
    assert.ok(fetchCalls.every((c) => c.url === OPENROUTER_API_URL && c.auth === `Bearer ${FAKE_OR_KEY}`));
    assert.equal(res.match.fighterA.ok, true);
    assert.equal(res.match.fighterB.ok, true);
    assert.equal(JSON.stringify(res.match).includes(FAKE_OR_KEY), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
