import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.STRIPE_CONNECTED_ACCOUNT_ID ||= "ca_test_offline";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_test_ads_webhook_e2e";
process.env.SHELTER_OWNER_HANDLES ||= "neuraldeepnet";
process.env.SHELTER_CLEAN_APPROVAL = "false";

const { db } = await import("../src/api/db");
const billing = await import("../src/api/services/billing");
const payments = await import("../src/api/services/payments");
const { recordConsentedCheckoutAttribution } = await import("../src/api/adsWebhookAttribution");

const TAG = `adswh-${Date.now().toString(36)}`;
const fakeSessions = new Map<string, billing.StripeCheckoutSession>();
let seq = 0;

before(async () => {
  await db.shelterSetting.upsert({
    where: { id: "shelter" },
    create: { id: "shelter", paused: false },
    update: { paused: false, pauseReason: null },
  });
  billing.useStripeGateway({
    listPrices: async () => [],
    createPrice: async () => {
      throw new Error("unused");
    },
    createCheckout: async (input) => {
      const id = `cs_live_${TAG}_${++seq}`;
      const firstLine = (input.line_items as Array<{ price_data?: { unit_amount?: number; currency?: string } }> | undefined)?.[0];
      const unitAmount = firstLine?.price_data?.unit_amount ?? Number(input.metadata?.amountCents ?? 0);
      const session: billing.StripeCheckoutSession = {
        id,
        livemode: true,
        status: "open",
        mode: input.mode ?? "payment",
        payment_status: "unpaid",
        amount_total: unitAmount,
        currency: firstLine?.price_data?.currency ?? "eur",
        url: `https://checkout.stripe.test/${id}`,
        client_reference_id: input.client_reference_id ?? null,
        metadata: (input.metadata ?? {}) as Record<string, string>,
      };
      fakeSessions.set(id, session);
      return session;
    },
    retrieveCheckout: async (sessionId) => {
      const s = fakeSessions.get(sessionId);
      if (!s) throw new Error(`missing session ${sessionId}`);
      return s;
    },
    retrieveSubscription: async () => {
      throw new Error("unused");
    },
  });
});

after(async () => {
  billing.useStripeGateway(null);
  await db.prepaidTopUp.deleteMany({ where: { userId: { startsWith: TAG } } }).catch(() => {});
  await db.prepaidEntry.deleteMany({ where: { account: { userId: { startsWith: TAG } } } }).catch(() => {});
  await db.prepaidAccount.deleteMany({ where: { userId: { startsWith: TAG } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { startsWith: TAG } } }).catch(() => {});
});

test("signed Stripe webhooks (completed & async_payment_succeeded) trigger order_created with oppref, while rejecting bad signatures & test mode", async () => {
  const priorKey = process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
  const origFetch = globalThis.fetch;
  process.env.OPENAI_ADS_CONVERSIONS_API_KEY = "test-placeholder";
  const sent: Array<{ id: string; type: string; amount: number; currency: string; oppref?: string }> = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { events: Array<{ id: string; type: string; oppref?: string; data: { amount: number; currency: string } }> };
    const ev = body.events[0];
    sent.push({ id: ev.id, type: ev.type, amount: ev.data.amount, currency: ev.data.currency, oppref: ev.oppref });
    return new Response(JSON.stringify({ accepted_events: 1 }), { status: 200 });
  };

  try {
    const userId = `${TAG}_u1`;
    await db.user.create({ data: { id: userId, handle: `${TAG}_h1`, name: "Ads Test" } });

    // 1. Bad signature must be rejected with zero CAPI calls
    const badRes = await billing.processWebhook({
      body: JSON.stringify({ id: `evt_bad_${TAG}`, type: "checkout.session.completed", livemode: true, data: { object: {} } }),
      headers: { "stripe-signature": "t=1,v1=invalid" },
    });
    assert.equal(badRes.outcome, "rejected");
    assert.equal(sent.length, 0);

    // 2. Live signed checkout.session.completed triggers order_created with oppref
    const started1 = await payments.startPrepaidTopUpCheckout({ userId, amountCents: 500 });
    assert.equal(started1.ok, true);
    if (!started1.ok) throw new Error(started1.detail);
    recordConsentedCheckoutAttribution({
      checkoutKey: "wallet:" + started1.topUpId,
      stripeSessionId: started1.checkoutSessionId,
      userId,
      kind: "wallet",
      ads: { consent: true, oppref: "e2e-oppref-1" },
    });
    const paidSession1: billing.StripeCheckoutSession = {
      ...fakeSessions.get(started1.checkoutSessionId)!,
      livemode: true,
      status: "complete",
      payment_status: "paid",
      payment_intent: `pi_live_${TAG}_1`,
    };
    fakeSessions.set(started1.checkoutSessionId, paidSession1);
    const body1 = JSON.stringify({
      id: `evt_live_1_${TAG}`,
      type: "checkout.session.completed",
      livemode: true,
      data: { object: paidSession1 },
    });
    const wh1 = await billing.processWebhook({
      body: body1,
      headers: { "stripe-signature": billing.signForTest(body1, process.env.STRIPE_WEBHOOK_SECRET!) },
    });
    assert.equal(wh1.outcome, "applied");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "order_created");
    assert.equal(sent[0].amount, 500);
    assert.equal(sent[0].currency, "EUR");
    assert.equal(sent[0].oppref, "e2e-oppref-1");
    assert.equal(
      sent[0].id,
      createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwwallet:" + started1.topUpId).digest("hex"),
    );

    // 3. Replaying a second webhook event for the same checkout must NOT fire a duplicate CAPI call
    const body1Dup = JSON.stringify({
      id: `evt_live_1_dup_${TAG}`,
      type: "checkout.session.completed",
      livemode: true,
      data: { object: paidSession1 },
    });
    const wh1Dup = await billing.processWebhook({
      body: body1Dup,
      headers: { "stripe-signature": billing.signForTest(body1Dup, process.env.STRIPE_WEBHOOK_SECRET!) },
    });
    assert.equal(wh1Dup.outcome, "applied");
    assert.equal(sent.length, 1);

    // 4. Live signed checkout.session.async_payment_succeeded triggers order_created
    const started2 = await payments.startPrepaidTopUpCheckout({ userId, amountCents: 1000 });
    assert.equal(started2.ok, true);
    if (!started2.ok) throw new Error(started2.detail);
    recordConsentedCheckoutAttribution({
      checkoutKey: "wallet:" + started2.topUpId,
      stripeSessionId: started2.checkoutSessionId,
      userId,
      kind: "wallet",
      ads: { consent: true, oppref: "e2e-oppref-async" },
    });
    const paidSession2: billing.StripeCheckoutSession = {
      ...fakeSessions.get(started2.checkoutSessionId)!,
      livemode: true,
      status: "complete",
      payment_status: "paid",
      payment_intent: `pi_live_${TAG}_2`,
    };
    fakeSessions.set(started2.checkoutSessionId, paidSession2);
    const body2 = JSON.stringify({
      id: `evt_live_async_${TAG}`,
      type: "checkout.session.async_payment_succeeded",
      livemode: true,
      data: { object: paidSession2 },
    });
    const wh2 = await billing.processWebhook({
      body: body2,
      headers: { "stripe-signature": billing.signForTest(body2, process.env.STRIPE_WEBHOOK_SECRET!) },
    });
    assert.equal(wh2.outcome, "applied");
    assert.equal(sent.length, 2);
    assert.equal(sent[1].type, "order_created");
    assert.equal(sent[1].amount, 1000);
    assert.equal(sent[1].oppref, "e2e-oppref-async");

    // 5. Test-mode webhook (livemode: false) must NEVER fire CAPI
    const started3 = await payments.startPrepaidTopUpCheckout({ userId, amountCents: 250 });
    assert.equal(started3.ok, true);
    if (!started3.ok) throw new Error(started3.detail);
    recordConsentedCheckoutAttribution({
      checkoutKey: "wallet:" + started3.topUpId,
      stripeSessionId: started3.checkoutSessionId,
      userId,
      kind: "wallet",
      ads: { consent: true, oppref: "e2e-oppref-testmode" },
    });
    const testSession3: billing.StripeCheckoutSession = {
      ...fakeSessions.get(started3.checkoutSessionId)!,
      livemode: false,
      status: "complete",
      payment_status: "paid",
      payment_intent: `pi_test_${TAG}_3`,
    };
    fakeSessions.set(started3.checkoutSessionId, testSession3);
    const body3 = JSON.stringify({
      id: `evt_testmode_${TAG}`,
      type: "checkout.session.completed",
      livemode: false,
      data: { object: testSession3 },
    });
    const wh3 = await billing.processWebhook({
      body: body3,
      headers: { "stripe-signature": billing.signForTest(body3, process.env.STRIPE_WEBHOOK_SECRET!) },
    });
    assert.equal(wh3.outcome, "applied");
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = origFetch;
    if (priorKey === undefined) delete process.env.OPENAI_ADS_CONVERSIONS_API_KEY;
    else process.env.OPENAI_ADS_CONVERSIONS_API_KEY = priorKey;
  }
});
