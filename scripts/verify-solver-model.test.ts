import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { completeWithGeminiGrounded, completeWithGeminiReasoning } from "@/api/services/model";

test("all Shelter model entry points are direct-key only; proxy fallback is absent", () => {
  const source = readFileSync(new URL("../src/api/services/model.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /createOpenRouter|openrouter\.chat|generateText\(/);
});

test("solver fails closed without a direct key instead of spending platform credits", async () => {
  let fetches = 0;
  await assert.rejects(() => completeWithGeminiReasoning({ system: "test", turns: [], apiKey: null, fetchImpl: async () => { fetches++; throw new Error("network forbidden"); } }), /No platform credits/);
  assert.equal(fetches, 0);
});

test("every fallback provider fetch requires its own successful reservation", async () => {
  let reserved = 0;
  let fetches = 0;
  const result = await completeWithGeminiReasoning({
    system: "test", turns: [{ role: "user", content: "hello" }], apiKey: "test-direct-key-not-secret",
    beforeProviderCall: async () => { reserved++; },
    fetchImpl: async () => { fetches++; return fetches === 1 ? new Response("not found", { status: 404 }) : Response.json({ candidates: [{ content: { parts: [{ text: "answer" }] } }] }); },
  });
  assert.equal(result.text, "answer");
  assert.equal(fetches, 2);
  assert.equal(reserved, 2);
});

test("failed reservation cannot leak through a fallback or network call", async () => {
  let fetches = 0;
  await assert.rejects(() => completeWithGeminiReasoning({
    system: "test", turns: [], apiKey: "test-direct-key-not-secret",
    beforeProviderCall: async () => { throw new Error("budget exhausted"); },
    fetchImpl: async () => { fetches++; throw new Error("network forbidden"); },
  }), /budget exhausted/);
  assert.equal(fetches, 0);
});

test("aborted solve cannot make provider calls", async () => {
  let fetches = 0;
  const abort = new AbortController(); abort.abort();
  await assert.rejects(() => completeWithGeminiReasoning({ system: "test", turns: [], signal: abort.signal, apiKey: "test-direct-key-not-secret", fetchImpl: async () => { fetches++; throw new Error("network forbidden"); } }));
  assert.equal(fetches, 0);
});

test("grounded calls retain real provider citation metadata and reservation hooks", async () => {
  let reserved = 0;
  const out = await completeWithGeminiGrounded({
    query: "project docs", apiKey: "test-direct-key-not-secret", beforeProviderCall: async () => { reserved++; },
    fetchImpl: async (_url, init) => {
      assert.match(String(init?.body), /google_search/);
      return Response.json({ candidates: [{ content: { parts: [{ text: "Source-backed summary" }] }, groundingMetadata: { webSearchQueries: ["project docs"], groundingChunks: [{ web: { uri: "https://example.org/docs", title: "Documentation" } }] } }] });
    },
  });
  assert.equal(reserved, 1);
  assert.deepEqual(out.citations, [{ title: "Documentation", url: "https://example.org/docs" }]);
});

test("verified BYOP modelOverride (gemini-4-neon) is prioritized and unverified model IDs fail closed", async () => {
  const seenUrls: string[] = [];
  const out = await completeWithGeminiReasoning({
    system: "test",
    turns: [{ role: "user", content: "ping" }],
    apiKey: "test-direct-key-not-secret",
    modelOverride: "gemini-4-neon",
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      return Response.json({ candidates: [{ content: { parts: [{ text: "neon-ok" }] } }] });
    },
  });
  assert.equal(out.model, "gemini-4-neon");
  assert.equal(out.text, "neon-ok");
  assert.match(seenUrls[0] ?? "", /models\/gemini-4-neon:generateContent/);

  let fabricatedCalls = 0;
  await assert.rejects(
    () =>
      completeWithGeminiReasoning({
        system: "test",
        turns: [{ role: "user", content: "ping" }],
        apiKey: "test-direct-key-not-secret",
        modelOverride: "gemini-99-imaginary",
        fetchImpl: async () => {
          fabricatedCalls++;
          throw new Error("must not call network");
        },
      }),
    /not in the verified live Gemini allowlist/,
  );
  assert.equal(fabricatedCalls, 0);
});
