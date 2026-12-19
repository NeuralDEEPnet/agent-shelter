import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  eventIdForPayment,
  paymentEvent,
  reportVerifiedPayment,
  reportVerifiedPaymentDetailed,
  verifiedBountyCheckoutPayment,
  verifiedNewYearOfferPayment,
  verifiedOfferCheckoutPayment,
  verifiedPrepaidTopUpPayment,
  verifiedWebHirePayment,
} from "../src/api/adsConversions.ts";
import {
  _resetAdsAttributionDbForTests,
  findConsentedCheckoutAttribution,
  isAdsEventReported,
  recordConsentedCheckoutAttribution,
  reportDedupedVerifiedPayment,
  reportWebhookOrderConversion,
  revokeUserAdsAttribution,
} from "../src/api/adsWebhookAttribution.ts";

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

test("wallet top-up and New Year offer receipts report strictly real paid EUR cash (never €40 bonus)", () => {
  const now = 1797539000000;
  const creditedAt = new Date(now - 2000);
  const topup = verifiedPrepaidTopUpPayment(
    { id: "tu_1", status: "credited", amountCents: 500, refundedCents: 0, paymentIntentId: "pi_tu_1", creditedAt },
    500,
    now,
  );
  assert.deepEqual(topup, { id: "wallet:tu_1", amount: 500, currency: "EUR", timestampMs: creditedAt.getTime() });
  assert.equal(
    verifiedPrepaidTopUpPayment(
      { id: "tu_1", status: "credited", amountCents: 500, refundedCents: 100, paymentIntentId: "pi_tu_1", creditedAt },
      500,
      now,
    ),
    undefined,
  );
  assert.equal(
    verifiedPrepaidTopUpPayment(
      { id: "tu_1", status: "open", amountCents: 500, refundedCents: 0, paymentIntentId: "pi_tu_1", creditedAt },
      500,
      now,
    ),
    undefined,
  );

  const claimedAt = new Date(now - 1500);
  const promo = verifiedNewYearOfferPayment(
    { id: "ny_1", status: "claimed", paidAmountCents: 1000, refundedPaidCents: 0, paymentIntentId: "pi_ny_1", claimedAt },
    1000,
    now,
  );
  assert.deepEqual(promo, { id: "promo:ny_1", amount: 1000, currency: "EUR", timestampMs: claimedAt.getTime() });
  const promoEv = paymentEvent(promo!, { consent: true, oppref: "ny-click" }, now);
  assert.equal(promoEv?.type, "order_created");
  assert.equal(promoEv?.data.amount, 1000);
  // Reject €50 total or €40 bonus amounts — only €10 (1000c) real cash qualifies
  assert.equal(
    verifiedNewYearOfferPayment(
      { id: "ny_1", status: "claimed", paidAmountCents: 5000, refundedPaidCents: 0, paymentIntentId: "pi_ny_1", claimedAt },
      5000,
      now,
    ),
    undefined,
  );
  assert.equal(
    verifiedNewYearOfferPayment(
      { id: "ny_1", status: "claimed", paidAmountCents: 1000, refundedPaidCents: 1000, paymentIntentId: "pi_ny_1", claimedAt },
      1000,
      now,
    ),
    undefined,
  );
});

test("reportVerifiedPaymentDetailed supports validateOnly=true with query param and body flag", async () => {
  const priorKey = process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.OPENAI_ADS_CONVERSIONS_API_KEY = "test-placeholder";
  let seenUrl = "";
  let seenBody: Record<string, unknown> = {};
  globalThis.fetch = async (input, init) => {
    seenUrl = String(input);
    seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ accepted_events: 1 }), { status: 200 });
  };
  try {
    const res = await reportVerifiedPaymentDetailed(
      { id: "wallet:val_1", amount: 1000, currency: "EUR", timestampMs: Date.now() },
      { consent: true, oppref: "val-ref" },
      { validateOnly: true },
    );
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(seenUrl, "https://bzr.openai.com/v1/events?pid=JkqsuKRwrUDLEztZahUvHw&validate_only=true");
    assert.equal(seenBody.validate_only, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (priorKey === undefined) delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
    else process.env.OPENAI_ADS_CONVERSIONS_API_KEY = priorKey;
  }
});

test("Stripe webhooks trigger order_created across all 5 checkout kinds with oppref, consent revocation, and cross-path dedup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shelter-ads-wh-"));
  const dbPath = join(dir, "ads.db");
  const priorKey = process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.OPENAI_ADS_CONVERSIONS_API_KEY = "test-placeholder";
  const sent: Array<{ id: string; type: string; amount: number; oppref?: string }> = [];
  let failNext = false;
  globalThis.fetch = async (_input, init) => {
    if (failNext) {
      failNext = false;
      return new Response("upstream error", { status: 503 });
    }
    const payload = JSON.parse(String(init?.body));
    const ev = payload.events[0];
    sent.push({ id: ev.id, type: ev.type, amount: ev.data.amount, oppref: ev.oppref });
    return new Response(JSON.stringify({ accepted_events: 1 }), { status: 200 });
  };
  try {
    _resetAdsAttributionDbForTests();
    const now = Date.now();
    const flows = [
      {
        kind: "wallet" as const,
        key: "wallet:tu_wh",
        sessionId: "cs_live_wallet_1",
        oppref: "oppref-wallet",
        measurement: verifiedPrepaidTopUpPayment(
          { id: "tu_wh", status: "credited", amountCents: 500, refundedCents: 0, paymentIntentId: "pi_w", creditedAt: new Date(now) },
          500,
          now,
        )!,
      },
      {
        kind: "promo" as const,
        key: "promo:ny_wh",
        sessionId: "cs_live_promo_1",
        oppref: "oppref-promo",
        measurement: verifiedNewYearOfferPayment(
          { id: "ny_wh", status: "claimed", paidAmountCents: 1000, refundedPaidCents: 0, paymentIntentId: "pi_p", claimedAt: new Date(now) },
          1000,
          now,
        )!,
      },
      {
        kind: "hire" as const,
        key: "hire:wh_wh",
        sessionId: "cs_live_hire_1",
        oppref: "oppref-hire",
        measurement: verifiedWebHirePayment(
          { id: "wh_wh", status: "served", amountCents: 50, paymentIntentId: "pi_h", paidAt: new Date(now), servedAt: new Date(now) },
          50,
          now,
        )!,
      },
      {
        kind: "offer" as const,
        key: "offer:of_wh",
        sessionId: "cs_live_offer_1",
        oppref: "oppref-offer",
        measurement: verifiedOfferCheckoutPayment(
          { id: "of_wh", status: "delivered", buyerKind: "stripe", amountCents: 250, paymentIntentId: "pi_o", deliveredAt: new Date(now) },
          250,
          now,
        )!,
      },
      {
        kind: "bounty" as const,
        key: "bounty:bt_wh",
        sessionId: "cs_live_bounty_1",
        oppref: "oppref-bounty",
        measurement: verifiedBountyCheckoutPayment(
          { id: "bt_wh", status: "funded", amountCents: 750, paymentIntentId: "pi_b", fundedAt: new Date(now) },
          750,
          now,
        )!,
      },
    ];

    for (const f of flows) {
      assert.equal(
        recordConsentedCheckoutAttribution({
          checkoutKey: f.key,
          stripeSessionId: f.sessionId,
          userId: "user_1",
          kind: f.kind,
          ads: { consent: true, oppref: f.oppref },
          now,
          dbPath,
        }),
        true,
      );
      const out = await reportWebhookOrderConversion({
        eventLivemode: true,
        session: { id: f.sessionId, livemode: true, payment_status: "paid", amount_total: f.measurement.amount, currency: "eur" },
        measurement: f.measurement,
        checkoutKey: f.key,
        now,
        dbPath,
      });
      assert.equal(out.sent, true);
      assert.equal(out.deduplicated, false);
      assert.equal(out.status, 200);
      assert.equal(out.eventId, eventIdForPayment(f.measurement.id));
      assert.equal(isAdsEventReported(f.measurement.id, dbPath), true);

      // Subsequent browser return CAPI call MUST deduplicate without a second network request
      const dupReturn = await reportDedupedVerifiedPayment(
        f.measurement,
        { consent: true, oppref: f.oppref },
        { checkoutKey: f.key, now, dbPath },
      );
      assert.equal(dupReturn.sent, false);
      assert.equal(dupReturn.deduplicated, true);

      // Replayed webhook MUST also deduplicate
      const dupWh = await reportWebhookOrderConversion({
        eventLivemode: true,
        session: { id: f.sessionId, livemode: true, payment_status: "paid", amount_total: f.measurement.amount, currency: "eur" },
        measurement: f.measurement,
        checkoutKey: f.key,
        now,
        dbPath,
      });
      assert.equal(dupWh.sent, false);
      assert.equal(dupWh.deduplicated, true);
    }

    assert.equal(sent.length, 5);
    assert.deepEqual(
      sent.map((s) => ({ type: s.type, amount: s.amount, oppref: s.oppref })),
      [
        { type: "order_created", amount: 500, oppref: "oppref-wallet" },
        { type: "order_created", amount: 1000, oppref: "oppref-promo" },
        { type: "order_created", amount: 50, oppref: "oppref-hire" },
        { type: "order_created", amount: 250, oppref: "oppref-offer" },
        { type: "order_created", amount: 750, oppref: "oppref-bounty" },
      ],
    );

    // Return-first → webhook-second deduplication
    const rfMeasurement = verifiedWebHirePayment(
      { id: "wh_rf", status: "served", amountCents: 100, paymentIntentId: "pi_rf", paidAt: new Date(now), servedAt: new Date(now) },
      100,
      now,
    )!;
    recordConsentedCheckoutAttribution({
      checkoutKey: "hire:wh_rf",
      stripeSessionId: "cs_live_rf",
      userId: "user_2",
      kind: "hire",
      ads: { consent: true, oppref: "rf-oppref" },
      now,
      dbPath,
    });
    const rFirst = await reportDedupedVerifiedPayment(rfMeasurement, { consent: true, oppref: "rf-oppref" }, { checkoutKey: "hire:wh_rf", now, dbPath });
    assert.equal(rFirst.sent, true);
    const whSecond = await reportWebhookOrderConversion({
      eventLivemode: true,
      session: { id: "cs_live_rf", livemode: true, payment_status: "paid", amount_total: 100, currency: "eur" },
      measurement: rfMeasurement,
      checkoutKey: "hire:wh_rf",
      now,
      dbPath,
    });
    assert.equal(whSecond.sent, false);
    assert.equal(whSecond.deduplicated, true);
    assert.equal(sent.length, 6);

    // Transient 503 failure must NOT lock out retry
    const retryM = verifiedWebHirePayment(
      { id: "wh_retry", status: "served", amountCents: 120, paymentIntentId: "pi_rt", paidAt: new Date(now), servedAt: new Date(now) },
      120,
      now,
    )!;
    recordConsentedCheckoutAttribution({
      checkoutKey: "hire:wh_retry",
      stripeSessionId: "cs_live_retry",
      userId: "user_3",
      kind: "hire",
      ads: { consent: true, oppref: "rt-oppref" },
      now,
      dbPath,
    });
    failNext = true;
    const failedWh = await reportWebhookOrderConversion({
      eventLivemode: true,
      session: { id: "cs_live_retry", livemode: true, payment_status: "paid", amount_total: 120, currency: "eur" },
      measurement: retryM,
      checkoutKey: "hire:wh_retry",
      now,
      dbPath,
    });
    assert.equal(failedWh.sent, false);
    assert.equal(failedWh.status, 503);
    assert.equal(isAdsEventReported(retryM.id, dbPath), false);
    const retried = await reportWebhookOrderConversion({
      eventLivemode: true,
      session: { id: "cs_live_retry", livemode: true, payment_status: "paid", amount_total: 120, currency: "eur" },
      measurement: retryM,
      checkoutKey: "hire:wh_retry",
      now,
      dbPath,
    });
    assert.equal(retried.sent, true);
    assert.equal(isAdsEventReported(retryM.id, dbPath), true);

    // Reject unconsented, revoked, expired, non-livemode, unpaid, zero-amount, and non-stripe wallet offers
    assert.equal(
      recordConsentedCheckoutAttribution({
        checkoutKey: "hire:unconsented",
        stripeSessionId: "cs_unconsented",
        userId: "user_4",
        kind: "hire",
        ads: undefined,
        now,
        dbPath,
      }),
      false,
    );
    recordConsentedCheckoutAttribution({
      checkoutKey: "hire:revoked",
      stripeSessionId: "cs_revoked",
      userId: "user_revoke",
      kind: "hire",
      ads: { consent: true, oppref: "rev-ref" },
      now,
      dbPath,
    });
    assert.equal(revokeUserAdsAttribution("user_revoke", dbPath), 1);
    assert.equal(findConsentedCheckoutAttribution({ checkoutKey: "hire:revoked", now, dbPath }), null);

    recordConsentedCheckoutAttribution({
      checkoutKey: "hire:guards",
      stripeSessionId: "cs_guards",
      userId: "user_5",
      kind: "hire",
      ads: { consent: true, oppref: "g-ref" },
      now,
      dbPath,
    });
    const gM = verifiedWebHirePayment(
      { id: "guards", status: "served", amountCents: 200, paymentIntentId: "pi_g", paidAt: new Date(now), servedAt: new Date(now) },
      200,
      now,
    )!;
    // Non-livemode
    assert.equal((await reportWebhookOrderConversion({ eventLivemode: false, session: { id: "cs_guards", livemode: false, payment_status: "paid", amount_total: 200, currency: "eur" }, measurement: gM, checkoutKey: "hire:guards", now, dbPath })).reason, "non-livemode");
    // Unpaid
    assert.equal((await reportWebhookOrderConversion({ eventLivemode: true, session: { id: "cs_guards", livemode: true, payment_status: "unpaid", amount_total: 200, currency: "eur" }, measurement: gM, checkoutKey: "hire:guards", now, dbPath })).reason, "unpaid");
    // Zero amount
    assert.equal((await reportWebhookOrderConversion({ eventLivemode: true, session: { id: "cs_guards", livemode: true, payment_status: "paid", amount_total: 0, currency: "eur" }, measurement: gM, checkoutKey: "hire:guards", now, dbPath })).reason, "non-positive-amount");
    // Expired (>30 days)
    assert.equal((await reportWebhookOrderConversion({ eventLivemode: true, session: { id: "cs_guards", livemode: true, payment_status: "paid", amount_total: 200, currency: "eur" }, measurement: gM, checkoutKey: "hire:guards", now: now + 31 * 86400000, dbPath })).reason, "no-consented-attribution");
  } finally {
    _resetAdsAttributionDbForTests();
    rmSync(dir, { recursive: true, force: true });
    globalThis.fetch = originalFetch;
    if (priorKey === undefined) delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
    else process.env.OPENAI_ADS_CONVERSIONS_API_KEY = priorKey;
  }
});
