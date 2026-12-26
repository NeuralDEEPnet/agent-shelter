// A model provider that starts refusing our request must not silence every resident at once.
//
//   npm test -- scripts/verify-model-fallback.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";

const model = await import("../src/api/services/model");

type Call = { model: string; budget: number | undefined; cap: number };
function provider(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { generationConfig: { maxOutputTokens: number; thinkingConfig?: { thinkingBudget: number } } };
    const call = { model: /models\/([^:]+):/.exec(url)![1]!, budget: body.generationConfig.thinkingConfig?.thinkingBudget, cap: body.generationConfig.maxOutputTokens };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const ok = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Here is my answer." }] } }] }));
const withFinishReason = (text: string, finishReason?: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ ...(finishReason ? { finishReason } : {}), content: { parts: [{ text }] } }],
    }),
  );
const refused = (status: number, message: string) => new Response(JSON.stringify({ error: { code: status, message } }), { status });
const ask = { apiKey: "server-test-key-123", system: "You are Minute.", turns: [{ role: "user" as const, content: "Hello" }], maxOutputTokens: 300 };
const routed = model.DIRECT_GEMINI_MODEL_ID;

for (const [who, call, isByo] of [
  ["the shelter's key", model.completeWithServerGemini, false],
  ["a caller's own key", model.completeTextWithByoGemini, true],
] as const) {
  test(`${who}: a model that refuses "no thinking" is asked again on its own terms, with room for the thinking`, async () => {
    const p = provider((c) => (c.budget === 0 ? refused(400, "Request contains an invalid argument.") : ok()));
    assert.equal(await call({ ...ask, fetchImpl: p.fetchImpl }), "Here is my answer.");
    assert.deepEqual(p.calls, [{ model: routed, budget: 0, cap: 300 }, { model: routed, budget: undefined, cap: 1_324 }]);
  });

  test(`${who}: a bad key is final, and a healthy model is asked once`, async () => {
    const bad = provider(() => refused(400, "API key not valid. Please pass a valid API key."));
    await assert.rejects(call({ ...ask, fetchImpl: bad.fetchImpl }));
    assert.equal(bad.calls.length, 1);
    const fine = provider(ok);
    await call({ ...ask, fetchImpl: fine.fetchImpl });
    assert.equal(fine.calls.length, 1);
  });

  // The buyer reads what to do next; the finish reason itself stays in the detail for the owner's log.
  const byoNote = isByo ? " Nothing fell back to Shelter stipend or platform credits." : "";
  const tooLongMessage = `The answer ran too long to finish, so it was not delivered. Try a shorter or narrower question.${byoNote}`;
  const stoppedMessage = `The model stopped before finishing its answer, so it was not delivered. Try rephrasing the question.${byoNote}`;

  test(`${who}: requireCompleteAnswer rejects MAX_TOKENS with ModelCallError`, async () => {
    const p = provider(() => withFinishReason("Partial answer...", "MAX_TOKENS"));
    await assert.rejects(
      call({ ...ask, requireCompleteAnswer: true, fetchImpl: p.fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof model.ModelCallError);
        assert.equal(err.message, tooLongMessage);
        assert.equal(err.detail, "finishReason=MAX_TOKENS");
        return true;
      },
    );
  });

  test(`${who}: requireCompleteAnswer rejects SAFETY with ModelCallError`, async () => {
    const p = provider(() => withFinishReason("Blocked midway", "SAFETY"));
    await assert.rejects(
      call({ ...ask, requireCompleteAnswer: true, fetchImpl: p.fetchImpl }),
      (err: unknown) => {
        assert.ok(err instanceof model.ModelCallError);
        assert.equal(err.message, stoppedMessage);
        assert.equal(err.detail, "finishReason=SAFETY");
        return true;
      },
    );
  });

  test(`${who}: MAX_TOKENS resolves without flag, and STOP or absent finishReason resolves with flag`, async () => {
    const maxTokensNoFlag = provider(() => withFinishReason("Partial answer...", "MAX_TOKENS"));
    assert.equal(await call({ ...ask, fetchImpl: maxTokensNoFlag.fetchImpl }), "Partial answer...");

    const stopWithFlag = provider(() => withFinishReason("Complete answer.", "STOP"));
    assert.equal(await call({ ...ask, requireCompleteAnswer: true, fetchImpl: stopWithFlag.fetchImpl }), "Complete answer.");

    const absentWithFlag = provider(() => withFinishReason("No reason field."));
    assert.equal(await call({ ...ask, requireCompleteAnswer: true, fetchImpl: absentWithFlag.fetchImpl }), "No reason field.");
  });
}

test("a routed model that is gone or down falls back to the last resort", async () => {
  if (routed === model.LAST_RESORT_GEMINI_MODEL) return;
  for (const status of [404, 429, 503]) {
    const p = provider((c) => (c.model === routed ? refused(status, "unavailable") : ok()));
    assert.equal(await model.completeWithServerGemini({ ...ask, fetchImpl: p.fetchImpl }), "Here is my answer.");
    assert.deepEqual(p.calls.map((c) => c.model), [routed, model.LAST_RESORT_GEMINI_MODEL]);
  }
});
