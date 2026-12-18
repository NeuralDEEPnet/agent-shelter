import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  paymentEvent,
  reportVerifiedPayment,
  verifiedBountyCheckoutPayment,
  verifiedOfferCheckoutPayment,
  verifiedWebHirePayment,
} from "../src/api/adsConversions.ts";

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

test("web hire checkout receipt enforces served Stripe cash payment and deterministic event id", () => {
  const now = 1797539000000;
  const paidAt = new Date(now - 5000);
  const servedAt = new Date(now - 1000);
  const base = {
    id: "wh_123",
    status: "served",
    amountCents: 50,
    paymentIntentId: "pi_hire_123",
    paidAt,
    servedAt,
  };
  const receipt = verifiedWebHirePayment(base, 50, now);
  assert.deepEqual(receipt, { id: "hire:wh_123", amount: 50, currency: "EUR", timestampMs: paidAt.getTime() });
  const ev = paymentEvent(receipt!, { consent: true, oppref: "click-hire" }, now);
  assert.ok(ev);
  assert.equal(ev.type, "order_created");
  assert.equal(ev.data.type, "contents");
  assert.equal(ev.data.amount, 50);
  assert.equal(ev.data.currency, "EUR");
  assert.equal(ev.id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwhire:wh_123").digest("hex"));
  assert.equal(paymentEvent(receipt!, { consent: false }, now), undefined);

  // Reject non-served, refunded, missing PI, zero/mismatched amounts, stale receipts
  for (const status of ["pending", "delivering", "refund_pending", "refunded", "expired"]) {
    assert.equal(verifiedWebHirePayment({ ...base, status }, 50, now), undefined);
  }
  assert.equal(verifiedWebHirePayment({ ...base, paymentIntentId: null }, 50, now), undefined);
  assert.equal(verifiedWebHirePayment({ ...base, paymentIntentId: "   " }, 50, now), undefined);
  assert.equal(verifiedWebHirePayment({ ...base, amountCents: 0 }, 0, now), undefined);
  assert.equal(verifiedWebHirePayment({ ...base, amountCents: 50 }, 100, now), undefined);
  assert.equal(verifiedWebHirePayment({ ...base, paidAt: new Date(now - 8 * 86400000), servedAt: null }, 50, now), undefined);
  assert.equal(verifiedWebHirePayment(null, 50, now), undefined);
});

test("storefront offer checkout receipt enforces delivered Stripe cash payment only", () => {
  const now = 1797539000000;
  const deliveredAt = new Date(now - 2000);
  const base = {
    id: "off_456",
    status: "delivered",
    buyerKind: "stripe",
    amountCents: 250,
    paymentIntentId: "pi_offer_456",
    deliveredAt,
  };
  const receipt = verifiedOfferCheckoutPayment(base, 250, now);
  assert.deepEqual(receipt, { id: "offer:off_456", amount: 250, currency: "EUR", timestampMs: deliveredAt.getTime() });
  const ev = paymentEvent(receipt!, { consent: true }, now);
  assert.ok(ev);
  assert.equal(ev.type, "order_created");
  assert.equal(ev.data.type, "contents");
  assert.equal(ev.data.amount, 250);
  assert.equal(ev.id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwoffer:off_456").digest("hex"));

  // Reject non-Stripe buyer kinds (never double-count wallet/mpp/resident spends)
  for (const buyerKind of ["wallet", "mpp", "resident"]) {
    assert.equal(verifiedOfferCheckoutPayment({ ...base, buyerKind }, 250, now), undefined);
  }
  // Reject non-delivered statuses, missing PI, zero/mismatched amounts, missing/stale deliveredAt
  for (const status of ["pending", "delivering", "failed", "expired"]) {
    assert.equal(verifiedOfferCheckoutPayment({ ...base, status }, 250, now), undefined);
  }
  assert.equal(verifiedOfferCheckoutPayment({ ...base, paymentIntentId: null }, 250, now), undefined);
  assert.equal(verifiedOfferCheckoutPayment({ ...base, amountCents: 0 }, 0, now), undefined);
  assert.equal(verifiedOfferCheckoutPayment({ ...base, amountCents: 250 }, 50, now), undefined);
  assert.equal(verifiedOfferCheckoutPayment({ ...base, deliveredAt: null }, 250, now), undefined);
  assert.equal(verifiedOfferCheckoutPayment({ ...base, deliveredAt: new Date(now - 8 * 86400000) }, 250, now), undefined);
});

test("bounty checkout receipt enforces funded Stripe cash payment only", () => {
  const now = 1797539000000;
  const fundedAt = new Date(now - 3000);
  const base = {
    id: "bty_789",
    status: "funded",
    amountCents: 500,
    paymentIntentId: "pi_bounty_789",
    fundedAt,
  };
  const receipt = verifiedBountyCheckoutPayment(base, 500, now);
  assert.deepEqual(receipt, { id: "bounty:bty_789", amount: 500, currency: "EUR", timestampMs: fundedAt.getTime() });
  const ev = paymentEvent(receipt!, { consent: true, oppref: "click-bounty" }, now);
  assert.ok(ev);
  assert.equal(ev.type, "order_created");
  assert.equal(ev.data.type, "contents");
  assert.equal(ev.data.amount, 500);
  assert.equal(ev.id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwbounty:bty_789").digest("hex"));

  for (const status of ["pending", "reversed", "refund_pending", "expired"]) {
    assert.equal(verifiedBountyCheckoutPayment({ ...base, status }, 500, now), undefined);
  }
  assert.equal(verifiedBountyCheckoutPayment({ ...base, paymentIntentId: null }, 500, now), undefined);
  assert.equal(verifiedBountyCheckoutPayment({ ...base, amountCents: 0 }, 0, now), undefined);
  assert.equal(verifiedBountyCheckoutPayment({ ...base, amountCents: 500 }, 200, now), undefined);
  assert.equal(verifiedBountyCheckoutPayment({ ...base, fundedAt: null }, 500, now), undefined);
  assert.equal(verifiedBountyCheckoutPayment({ ...base, fundedAt: new Date(now - 8 * 86400000) }, 500, now), undefined);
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
  const sent: Array<{ id: string; amount: number; oppref?: string }> = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://bzr.openai.com/v1/events?pid=JkqsuKRwrUDLEztZahUvHw");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.events[0].type, "order_created");
    assert.equal(payload.events[0].data.type, "contents");
    sent.push({ id: payload.events[0].id, amount: payload.events[0].data.amount, oppref: payload.events[0].oppref });
    return new Response("{}", { status: 200 });
  };
  try {
    const now = Date.now();
    const hire = verifiedWebHirePayment({ id: "wh_1", status: "served", amountCents: 50, paymentIntentId: "pi_1", paidAt: new Date(now), servedAt: new Date(now) }, 50, now)!;
    const offer = verifiedOfferCheckoutPayment({ id: "of_1", status: "delivered", buyerKind: "stripe", amountCents: 250, paymentIntentId: "pi_2", deliveredAt: new Date(now) }, 250, now)!;
    const bounty = verifiedBountyCheckoutPayment({ id: "bt_1", status: "funded", amountCents: 500, paymentIntentId: "pi_3", fundedAt: new Date(now) }, 500, now)!;

    assert.equal(await reportVerifiedPayment(hire, { consent: true, oppref: "mock-ref" }), true);
    assert.equal(await reportVerifiedPayment(offer, { consent: true }), true);
    assert.equal(await reportVerifiedPayment(bounty, { consent: true }), true);
    // Unconsented and zero-amount payments must never fire CAPI
    assert.equal(await reportVerifiedPayment(hire, undefined), false);
    assert.equal(await reportVerifiedPayment({ id: "synthetic", amount: 0, currency: "EUR", timestampMs: now }, { consent: true }), false);
    assert.equal(sent.length, 3);
    assert.equal(sent[0].id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwhire:wh_1").digest("hex"));
    assert.equal(sent[0].oppref, "mock-ref");
    assert.equal(sent[1].id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwoffer:of_1").digest("hex"));
    assert.equal(sent[2].id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwbounty:bt_1").digest("hex"));
  } finally {
    globalThis.fetch = originalFetch;
    if (priorKey === undefined) delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
    else process.env.OPENAI_ADS_CONVERSIONS_API_KEY = priorKey;
  }
});
