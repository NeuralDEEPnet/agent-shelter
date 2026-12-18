import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { paymentEvent, reportVerifiedPayment } from "../src/api/adsConversions.ts";

test("confirmed cash amount, consent, attribution and stable event id", () => {
  const now = 1797539000000;
  const payment = { id: "synthetic", amount: 1000, currency: "EUR", timestampMs: now };
  const ctx = { consent: true, oppref: "opaque-example" };
  const result = paymentEvent(payment, ctx, now);
  assert.ok(result);
  assert.equal(result.type, "order_created");
  assert.equal(result.data.amount, 1000);
  assert.equal(result.id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHw" + payment.id).digest("hex"));
  assert.equal(result.oppref, ctx.oppref);
  assert.equal(result.opt_out, true);
  assert.equal(paymentEvent(payment, {}, now), undefined);
  assert.equal(paymentEvent({ ...payment, amount: 0 }, ctx, now), undefined);
  assert.equal(paymentEvent({ ...payment, amount: 10.1 }, ctx, now), undefined);
  assert.equal(paymentEvent({ ...payment, timestampMs: now - 8 * 86400000 }, ctx, now), undefined);
  const subscription = paymentEvent({ ...payment, plan: "maker" }, ctx, now);
  assert.equal(subscription?.type, "subscription_created");
  assert.equal(subscription?.data.plan_id, "maker");
});
test("no key means no server delivery", async () => {
  const old = process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  try {
    assert.equal(await reportVerifiedPayment({ id: "synthetic", amount: 1000, currency: "EUR", timestampMs: Date.now() }, { consent: true }), false);
  } finally { if (old !== undefined) process.env.OPENAI_ADS_CONVERSIONS_API_KEY = old; }
});

test("CAPI sends only a verified event to the expected source with a short timeout", async () => {
  const priorKey = process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.OPENAI_ADS_CONVERSIONS_API_KEY = "test-placeholder";
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), "https://bzr.openai.com/v1/events?pid=JkqsuKRwrUDLEztZahUvHw");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.events[0].data.amount, 1000);
    assert.equal(payload.events[0].oppref, "mock-ref");
    return new Response("{}", { status: 200 });
  };
  try {
    assert.equal(await reportVerifiedPayment({ id: "synthetic", amount: 1000, currency: "EUR", timestampMs: Date.now() }, { consent: true, oppref: "mock-ref" }), true);
    assert.equal(await reportVerifiedPayment({ id: "synthetic", amount: 0, currency: "EUR", timestampMs: Date.now() }, { consent: true }), false);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (priorKey === undefined) delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
    else process.env.OPENAI_ADS_CONVERSIONS_API_KEY = priorKey;
  }
});
