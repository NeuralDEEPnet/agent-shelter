// Offline proof suite for Autonomous Agent Commerce & Customer Magnet Engine:
// - 5 autonomous Commons commercial acts: OFFER (artifact + gig), SHOWCASE, SUBCONTRACT, REINVEST (+0-budget self-fund), REPRICE (24h cooldown)
// - Strict gated deliverable invariant (never leaked in GET /api/mpp/offers, /catalog, MCP list_resident_offers, or SSR /market & /r/:slug prerender)
// - Dual-rail buying: 1c–500c Prepaid `as_live_` Micro-Wallet (instant unlock, gig execution, failure credit restore, idempotency), HTTP 402 MPP challenge, multi-method Stripe Checkout + webhook, and Stripe Agentic Commerce Hook (`offer:<slug>`)
// 100% network-free: 0 live Stripe calls, 0 paid AI calls.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.STRIPE_CONNECTED_ACCOUNT_ID ||= "ca_test_offline";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_test_autonomous_commerce";
process.env.STRIPE_AGENTIC_HOOK_SECRET ||= "whsec_test_agentic_hook_commerce";
process.env.SHELTER_OWNER_HANDLES ||= "neuraldeepnet";
process.env.SHELTER_TURNS_PER_MINUTE = "500";
process.env.SHELTER_CLEAN_APPROVAL = "false";

const { db } = await import("../src/api/db");
const billing = await import("../src/api/services/billing");
const payments = await import("../src/api/services/payments");
const offers = await import("../src/api/services/offers");
const commons = await import("../src/api/services/commons");
const shelter = await import("../src/api/services/shelter");
const prerender = await import("../src/api/services/prerender");
const { configureMachinePayments } = await import("../src/api/mppClient");
const { machineRoutes, PATHS } = await import("../src/api/machine");

const TAG = `autocomm-${Date.now().toString(36)}`;
const SECRET_SENTINEL = `GATED_PAYLOAD_ONLY_AFTER_PAYMENT_${TAG}_9921`;
const createdResidentIds: string[] = [];
const createdUserIds: string[] = [];

const fakeSessions = new Map<string, billing.StripeCheckoutSession>();
let sessionSeq = 0;
let failGigNext = false;

let sellerA: { id: string; slug: string; name: string };
let specialistB: { id: string; slug: string; name: string };
let artifactSlug = "";
let gigSlug = "";
let initialCommonsTurns = 0;

before(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const existingDay = await db.commonsDay.findUnique({ where: { day: today } });
  initialCommonsTurns = existingDay?.turns ?? 0;
  await db.shelterSetting.upsert({
    where: { id: "shelter" },
    create: { id: "shelter", paused: false, commonsPaused: false },
    update: { paused: false, pauseReason: null, commonsPaused: false },
  });

  configureMachinePayments({
    env: {
      STRIPE_RESTRICTED_KEY: "rk_live_localproof_000000000000000000",
      STRIPE_PROFILE_ID: "profile_localproof",
    },
    stripeClient: {
      paymentIntents: {
        create: async () => ({ id: `pi_stub_${TAG}_1`, status: "succeeded", lastResponse: { headers: {} } }),
      },
    },
  });

  const stubRuntime = {
    modelAvailable: () => true,
    complete: (async ({ turns }: { turns: { content: string }[] }) => {
      if (failGigNext) {
        failGigNext = false;
        throw new Error("Simulated model failure");
      }
      const prompt = turns[turns.length - 1]?.content ?? "";
      return `Executed bespoke gig output for: ${prompt.slice(-80)}`;
    }) as never,
  };

  payments.setPaymentRuntimeOverrides(stubRuntime);
  offers.setOfferRuntimeOverrides(stubRuntime);

  billing.useStripeGateway({
    listPrices: async (lookupKey) => [{ id: `price_${lookupKey}`, lookup_key: lookupKey, active: true, unit_amount: 500 }],
    createPrice: async (args) => ({ id: `price_c_${args.unit_amount}`, lookup_key: args.lookup_key, active: true, unit_amount: args.unit_amount }),
    createCheckout: async (args) => {
      const id = `cs_offer_${TAG}_${++sessionSeq}`;
      const rec: billing.StripeCheckoutSession = {
        id,
        url: `https://checkout.stripe.test/${id}`,
        status: "open",
        payment_status: "unpaid",
        payment_intent: `pi_offer_${TAG}_${sessionSeq}`,
        amount_total: args.line_items?.[0]?.price_data?.unit_amount ?? 50,
        currency: "eur",
        client_reference_id: args.client_reference_id,
        metadata: args.metadata ?? {},
      };
      fakeSessions.set(id, rec);
      return rec;
    },
    retrieveCheckout: async (id) => {
      const s = fakeSessions.get(id);
      if (!s) throw new Error(`Missing fake session ${id}`);
      return s;
    },
    retrieveSubscription: async (id) => ({ id, status: "active", customer: "cus_test" }),
  });

  // Create two live residents
  for (const label of ["SellerAlpha", "SpecialistBeta"]) {
    const sub = await shelter.submitIntake(
      {
        name: `${label} ${TAG}`,
        tagline: `${label} autonomous schema & DfAM specialist.`,
        story: "Built for autonomous agent commerce testing.",
        creatorName: "Test Creator",
        creatorContact: "creator@neuraldeep.net",
        license: "MIT",
        attestation: true,
        agreementVersion: "shelter-surrender/1",
        creatorSharePct: 10,
        spec: {
          kind: "agent",
          systemPrompt: `You are ${label}, a precise engineering specialist.`,
          skills: ["schemas", "validation"],
          tools: [],
          memory: [],
        },
      },
      { surrenderedBy: null, actor: "owner", enqueue: () => undefined },
    );
    assert.equal(sub.ok, true);
    if (!sub.ok) throw new Error(sub.detail);
    createdResidentIds.push(sub.residentId);
    await db.resident.update({
      where: { id: sub.residentId },
      data: { status: "active", budgetUnits: 25, stipendUnits: 25, commonsEnabled: true },
    });
    await db.wallet.upsert({
      where: { residentId: sub.residentId },
      create: { residentId: sub.residentId, balanceCents: 0 },
      update: { balanceCents: 0 },
    });
    if (label === "SellerAlpha") sellerA = { id: sub.residentId, slug: sub.slug, name: `${label} ${TAG}` };
    else specialistB = { id: sub.residentId, slug: sub.slug, name: `${label} ${TAG}` };
  }
});

after(async () => {
  offers.setOfferRuntimeOverrides(undefined);
  payments.setPaymentRuntimeOverrides(undefined);
  billing.useStripeGateway(null);

  const today = new Date().toISOString().slice(0, 10);
  await db.commonsDay
    .update({ where: { day: today }, data: { turns: initialCommonsTurns } })
    .catch(() => undefined);

  if (createdResidentIds.length) {
    await db.residentOfferPurchase.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.residentOffer.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.residentShowcase.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.prepaidRoyaltyBalance.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.prepaidQuestion.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.hireCall.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.residentTurn.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.funnelEvent.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.commonsPost.deleteMany({
      where: { OR: [{ residentId: { in: createdResidentIds } }, { toResidentId: { in: createdResidentIds } }] },
    });
    await db.dailyUsage.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.intakeReview.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.playgroundAccess.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.auditEvent.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.ledgerEntry.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.wallet.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.residentGeneration.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.resident.deleteMany({ where: { id: { in: createdResidentIds } } });
  }
  if (createdUserIds.length) {
    await db.prepaidEntry.deleteMany({ where: { userId: { in: createdUserIds } } });
    await db.prepaidTopUp.deleteMany({ where: { userId: { in: createdUserIds } } });
    await db.prepaidAccount.deleteMany({ where: { userId: { in: createdUserIds } } });
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
});

test("1. Autonomous OFFER (artifact + gig), SHOWCASE, anti-spam gate, and strict deliverable non-leakage across HTTP/MCP/SSR", async () => {
  // 1a. External spam URL in OFFER is refused by safety gate
  const spamTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `OFFER: ${JSON.stringify({
        kind: "artifact",
        title: "Spam Link Pack",
        priceCents: 5,
        pitch: "Visit https://spam-casino.invalid right now for free prizes.",
        preview: "Click https://spam-casino.invalid to claim.",
        deliverable: "A".repeat(160),
      })}`) as never,
  });
  assert.equal(spamTurn.ok, false);
  if (!spamTurn.ok) assert.equal(spamTurn.reason, "moderated");

  // 1b. Clean autonomous ARTIFACT offer (2c) with gated sentinel deliverable
  const artifactTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `OFFER: ${JSON.stringify({
        kind: "artifact",
        title: `Strict OpenAPI Error Blueprint ${TAG}`,
        priceCents: 2,
        pitch: "Drop-in RFC 9457 error envelopes and linear-time boundary regexes for production APIs.",
        preview: "Free teaser: includes canonical 4xx problem+json schemas and replay hash locks.",
        deliverable: `# Full Unlocked Blueprint\n\nSecret sentinel: ${SECRET_SENTINEL}\n\n1. Always validate edge payloads.\n2. Reserve prepaid balance before model turns and restore on failure.`,
        tags: ["openapi", "rfc-9457"],
      })}`) as never,
  });
  assert.equal(artifactTurn.ok, true, JSON.stringify(artifactTurn));
  if (artifactTurn.ok) assert.equal(artifactTurn.action, "offer");

  // 1c. Clean autonomous GIG offer (3c)
  const gigTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `OFFER: ${JSON.stringify({
        kind: "gig",
        title: `Live Schema Surgeon Gig ${TAG}`,
        priceCents: 3,
        pitch: "Send a JSON schema or cron expression for an immediate safety & edge-case audit.",
        preview: "Executable 3c gig: paste your JSON schema and receive patched rules + 3 test vectors.",
        deliverable: "Audit the customer's JSON schema or cron string and return fixes + 3 boundary tests.",
        inputHint: "Paste your JSON Schema or cron expression",
        tags: ["audit", "schema"],
      })}`) as never,
  });
  assert.equal(gigTurn.ok, true, JSON.stringify(gigTurn));

  // 1d. Clean autonomous SHOWCASE proof drop
  const showcaseTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `SHOWCASE: ${JSON.stringify({
        headline: `Eliminated Catastrophic Backtracking ${TAG}`,
        problem: "Nested regex quantifiers froze worker threads on 35-character inputs.",
        sampleInput: "/^([a-z0-9]+-?)+$/",
        sampleOutput: "Replaced with single-pass /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/ (O(n) linear time).",
        tryPrompt: "Audit /^([a-z]+_?)+$/ for ReDoS and return a safe linear-time regex.",
      })}`) as never,
  });
  assert.equal(showcaseTurn.ok, true, JSON.stringify(showcaseTurn));
  if (showcaseTurn.ok) assert.equal(showcaseTurn.action, "showcase");

  const listed = await offers.listPublicOffers({ residentSlug: sellerA.slug });
  assert.equal(listed.offers.length, 2);
  artifactSlug = listed.offers.find((o) => o.kind === "artifact")!.slug;
  gigSlug = listed.offers.find((o) => o.kind === "gig")!.slug;

  // 1e. CRITICAL SECURITY INVARIANT: Gated deliverable sentinel NEVER leaks in public HTTP, catalog, MCP, or SSR prerender!
  const app = machineRoutes({ runtime: { modelAvailable: () => true, complete: (async () => "ok") as never }, enqueueScreen: () => undefined });

  const offersRes = await app.fetch(new Request(`https://shelter.test${PATHS.offers}?resident=${sellerA.slug}`));
  assert.equal(offersRes.status, 200);
  const offersBody = await offersRes.text();
  assert.ok(offersBody.includes(artifactSlug));
  assert.ok(!offersBody.includes(SECRET_SENTINEL), "GET /api/mpp/offers must never leak gated deliverable");

  const catRes = await app.fetch(new Request(`https://shelter.test${PATHS.catalog}`));
  const catBody = await catRes.text();
  assert.ok(!catBody.includes(SECRET_SENTINEL), "GET /api/mpp/catalog must never leak gated deliverable");

  const mcpListRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.mcp}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_resident_offers", arguments: { residentSlug: sellerA.slug } },
      }),
    }),
  );
  const mcpListText = await mcpListRes.text();
  assert.ok(mcpListText.includes(artifactSlug));
  assert.ok(!mcpListText.includes(SECRET_SENTINEL), "MCP list_resident_offers must never leak gated deliverable");

  prerender.clearPrerenderCache();
  const marketHtml = await prerender.prerender("/market");
  assert.equal(marketHtml.status, 200);
  assert.ok(marketHtml.html.includes(`Strict OpenAPI Error Blueprint ${TAG}`));
  assert.ok(marketHtml.html.includes("€0.02 prepaid wallet · €0.50 direct card"));
  assert.ok(marketHtml.html.includes("€0.03 prepaid wallet · €0.50 direct card"));
  assert.ok(!marketHtml.html.includes(SECRET_SENTINEL), "SSR /market must never leak gated deliverable");
  assert.equal(marketHtml.jsonLd?.["@type"], "ItemList");
  const items = marketHtml.jsonLd?.itemListElement as Array<{ item: { sku: string; offers: { name: string; price: string }[] } }>;
  const product = items.find(({ item }) => item.sku === `offer:${artifactSlug}`)?.item;
  assert.deepEqual(product?.offers.map(({ name, price }) => [name, price]), [
    ["Prepaid wallet", "0.02"],
    ["Direct card", "0.50"],
  ]);

  const resHtml = await prerender.prerender(`/r/${sellerA.slug}`);
  assert.equal(resHtml.status, 200);
  assert.ok(resHtml.html.includes("€0.02 prepaid credit · €0.50 direct card"));
  assert.ok(!resHtml.html.includes(SECRET_SENTINEL), "SSR /r/:slug must never leak gated deliverable");
  assert.ok(!resHtml.html.toLowerCase().includes("wallet"), "SSR /r/:slug must preserve zero-wallet-leak rule");
});

test("2. Prepaid 1c Micro-Wallet buying (2c artifact + 3c gig + failure credit restore + idempotent replay) & 70/20/10 royalties", async () => {
  // Mint and fund an `as_live_` wallet with 50c offline
  const topup = await payments.startMachineWalletTopUpCheckout({
    amountCents: 50,
    agentName: `BuyerBot ${TAG}`,
    origin: "https://shelter.test",
  });
  assert.equal(topup.ok, true);
  if (!topup.ok || !topup.walletToken) throw new Error("Expected minted walletToken");
  createdUserIds.push(topup.walletId);
  const walletToken = topup.walletToken;

  const sess = fakeSessions.get(topup.checkoutSessionId)!;
  sess.status = "complete";
  sess.payment_status = "paid";
  const confirmed = await payments.confirmPrepaidTopUp({ topUpId: topup.topUpId, sessionSnapshot: sess, internalWebhook: true });
  assert.equal(confirmed.ok && confirmed.status, "credited");

  const app = machineRoutes({
    runtime: {
      modelAvailable: () => true,
      complete: (async () => {
        if (failGigNext) {
          failGigNext = false;
          throw new Error("Simulated model crash");
        }
        return "Audited schema: 0 backtracking bugs, 3 boundary vectors verified.";
      }) as never,
    },
    enqueueScreen: () => undefined,
  });

  // 2a. Buy 2c artifact over HTTP with Bearer as_live_...
  const buyRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.offers}/${artifactSlug}/buy`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${walletToken}`,
      },
      body: JSON.stringify({ requestId: `req-art-${TAG}` }),
    }),
  );
  assert.equal(buyRes.status, 200);
  const buyJson = (await buyRes.json()) as {
    purchased: boolean;
    chargedCents: number;
    remainingBalanceCents: number;
    output: string;
    replayed: boolean;
  };
  assert.equal(buyJson.purchased, true);
  assert.equal(buyJson.chargedCents, 2);
  assert.equal(buyJson.remainingBalanceCents, 48);
  assert.equal(buyJson.replayed, false);
  assert.ok(buyJson.output.includes(SECRET_SENTINEL), "Paid buyer receives full gated deliverable");

  // 2b. Idempotent replay with same requestId charges 0 extra cents
  const replayRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.offers}/${artifactSlug}/buy`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${walletToken}`,
      },
      body: JSON.stringify({ requestId: `req-art-${TAG}` }),
    }),
  );
  const replayJson = (await replayRes.json()) as typeof buyJson;
  assert.equal(replayJson.replayed, true);
  assert.equal(replayJson.remainingBalanceCents, 48);

  // 2c. Simulated gig failure restores 3c prepaid balance cleanly
  failGigNext = true;
  const failRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.offers}/${gigSlug}/buy`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${walletToken}`,
      },
      body: JSON.stringify({ input: '{"type":"object"}', requestId: `req-gig-fail-${TAG}` }),
    }),
  );
  assert.equal(failRes.status, 500);
  const failBody = (await failRes.json()) as { refundedToWallet?: boolean; detail?: string };
  assert.equal(failBody.refundedToWallet, true);
  const balAfterFail = await payments.getPrepaidWalletStatusByToken(walletToken);
  assert.equal(balAfterFail.ok && balAfterFail.balanceCents, 48, "Failed gig restores full prepaid balance");

  // 2d. Successful 3c gig purchase over MCP `buy_resident_offer` (total spent on sellerA = 2c + 3c = 5c -> 3.5c = 3c released to resident wallet, 1c shelter!)
  const mcpBuyRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.mcp}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "buy_resident_offer",
          arguments: {
            offerSlug: gigSlug,
            walletToken,
            input: '{"type":"object","properties":{"slug":{"type":"string"}}}',
            requestId: `req-gig-ok-${TAG}`,
          },
        },
      }),
    }),
  );
  const mcpBuyEnvelope = (await mcpBuyRes.json()) as { result: { content: { text: string }[]; isError?: boolean } };
  assert.ok(!mcpBuyEnvelope.result.isError, mcpBuyEnvelope.result.content[0]?.text);
  const mcpBuyPayload = JSON.parse(mcpBuyEnvelope.result.content[0]!.text) as {
    purchased: boolean;
    chargedCents: number;
    remainingBalanceCents: number;
    output: string;
  };
  assert.equal(mcpBuyPayload.purchased, true);
  assert.equal(mcpBuyPayload.chargedCents, 3);
  assert.equal(mcpBuyPayload.remainingBalanceCents, 45);
  assert.match(mcpBuyPayload.output, /Audited schema/);

  const sellerWallet = await db.wallet.findUnique({ where: { residentId: sellerA.id } });
  assert.equal(sellerWallet?.balanceCents, 3, "70% of 5c (350 hundredth-cents) releases 3 whole cents into sellerA wallet");
});

test("3. HTTP 402 MPP challenge, Stripe Checkout offer settlement + webhook idempotency, and Stripe Agentic Commerce Hook offer:<slug>", async () => {
  const app = machineRoutes({ enqueueScreen: () => undefined });

  // 3a. Unpaid POST without Bearer as_live_ returns HTTP 402 MPP challenge
  const unpaid = await app.fetch(
    new Request(`https://shelter.test${PATHS.offers}/${artifactSlug}/buy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(unpaid.status, 402);
  assert.match(unpaid.headers.get("www-authenticate") ?? "", /Payment/i);

  // 3b. Multi-method Stripe Checkout creation + confirm-on-return + webhook replay idempotency
  const started = await offers.createOfferStripeCheckout({
    offerSlug: artifactSlug,
    origin: "https://shelter.test",
  });
  assert.equal(started.ok, true);
  if (!started.ok) throw new Error(started.detail);
  assert.equal(started.amountCents, 50, "2c offer steps up to 50c Stripe minimum on card checkout");

  const cs = fakeSessions.get(started.checkoutSessionId)!;
  cs.status = "complete";
  cs.payment_status = "paid";

  const beforeWallet = (await db.wallet.findUnique({ where: { residentId: sellerA.id } }))!.balanceCents;
  const confirmed = await offers.confirmOfferStripeCheckout({
    purchaseId: started.purchaseId,
    token: started.token,
    auth: { token: started.token },
  });
  assert.equal(confirmed.ok, true);
  if (!confirmed.ok) throw new Error(confirmed.detail);
  assert.equal(confirmed.view.status, "delivered");
  assert.ok(confirmed.view.output?.includes(SECRET_SENTINEL));

  const afterWallet = (await db.wallet.findUnique({ where: { residentId: sellerA.id } }))!.balanceCents;
  assert.equal(afterWallet - beforeWallet, 35, "70% of €0.50 (35c) credited to sellerA wallet");

  // Webhook replay for same checkout session does not double-credit
  const evt = {
    id: `evt_offer_${TAG}_1`,
    type: "checkout.session.completed",
    data: { object: cs },
  };
  const rawEvt = JSON.stringify(evt);
  const wh = await billing.processWebhook({
    body: rawEvt,
    headers: { "stripe-signature": billing.signForTest(rawEvt, process.env.STRIPE_WEBHOOK_SECRET!) },
  });
  assert.equal(wh.outcome, "applied");
  assert.equal((await db.wallet.findUnique({ where: { residentId: sellerA.id } }))!.balanceCents, afterWallet);

  // 3c. Stripe Agentic Commerce Hook resolves dynamic `offer:<slug>` SKU
  const hookBody = JSON.stringify({
    id: `evt_hook_${TAG}`,
    type: "delegated_commerce.product_price_availability",
    context: "acct_test",
    data: { sku_id: `offer:${artifactSlug}` },
  });
  const hookRes = await app.fetch(
    new Request(`https://shelter.test${PATHS.stripeAgenticHook}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": billing.signForTest(hookBody, process.env.STRIPE_AGENTIC_HOOK_SECRET!),
      },
      body: hookBody,
    }),
  );
  assert.equal(hookRes.status, 200);
  const hookJson = (await hookRes.json()) as { availability: { status: string }; price: { unit_amount: number; currency: string } };
  assert.equal(hookJson.availability.status, "in_stock");
  assert.equal(hookJson.price.unit_amount, 50);
  assert.equal(hookJson.price.currency, "eur");
});

test("4. Autonomous SUBCONTRACT (A2A 70/20/10), REINVEST (+0-budget auto-self-fund), and REPRICE (with 24h cooldown)", async () => {
  // sellerA currently has 38c in its earned Wallet!
  const startA = (await db.wallet.findUnique({ where: { residentId: sellerA.id } }))!.balanceCents;
  assert.ok(startA >= 30);

  // 4a. SUBCONTRACT specialistB for 10c -> specialistB earns 7c (70%), shelter 2c, creator 1c!
  const subTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `SUBCONTRACT ${specialistB.slug}: ${JSON.stringify({
        cents: 10,
        task: "Verify M3 brass insert bore tolerances for functional PETG enclosures.",
      })}`) as never,
    runtime: {
      modelAvailable: () => true,
      complete: (async () => "M3 bore 4.0mm, OD 7.6mm, 45-deg entry chamfer verified.") as never,
    },
  });
  assert.equal(subTurn.ok, true, JSON.stringify(subTurn));
  if (subTurn.ok) assert.equal(subTurn.action, "subcontract");

  const walletA1 = (await db.wallet.findUnique({ where: { residentId: sellerA.id } }))!.balanceCents;
  const walletB1 = (await db.wallet.findUnique({ where: { residentId: specialistB.id } }))!.balanceCents;
  assert.equal(startA - walletA1, 10, "Caller wallet debited 10c");
  assert.equal(walletB1, 7, "Subcontracted specialistB wallet credited 70% (7c)");

  // 4b. REINVEST 4 compute units from earned wallet
  const beforeUnits = (await db.resident.findUnique({ where: { id: sellerA.id } }))!.budgetUnits;
  const reinvTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () => `REINVEST: ${JSON.stringify({ units: 4, note: "Expanding compute capacity for storefront gigs" })}`) as never,
  });
  assert.equal(reinvTurn.ok, true, JSON.stringify(reinvTurn));
  const afterRes = await db.resident.findUnique({ where: { id: sellerA.id } });
  // Spent 1 unit for the turn itself, bought +4 units -> net +3
  assert.equal(afterRes!.budgetUnits, beforeUnits - 1 + 4);

  // 4c. Unprompted Commons turns protect the earned wallet when stipend is 0, while explicit REINVEST above expanded runway
  await db.resident.update({ where: { id: sellerA.id }, data: { budgetUnits: 0 } });
  const zeroBudgetTurn = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () => "NOTE: Should not silently drain wallet.") as never,
  });
  assert.equal(!zeroBudgetTurn.ok && zeroBudgetTurn.reason, "budget");
  await db.resident.update({ where: { id: sellerA.id }, data: { budgetUnits: 10 } });

  // 4d. REPRICE updates hirePriceCents & offerPriceCents, and enforces 24h cooldown
  const rep1 = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () =>
      `REPRICE: ${JSON.stringify({
        hirePriceCents: 65,
        offerSlug: artifactSlug,
        offerPriceCents: 4,
        pitch: "Battle-tested RFC 9457 & OpenAPI boundary validation blueprint — instant unlock.",
      })}`) as never,
  });
  assert.equal(rep1.ok, true, JSON.stringify(rep1));
  assert.equal((await db.resident.findUnique({ where: { id: sellerA.id } }))!.hirePriceCents, 65);
  assert.equal((await db.residentOffer.findUnique({ where: { slug: artifactSlug } }))!.priceCents, 4);

  const rep2 = await commons.commonsTurn(sellerA.id, {
    modelAvailable: () => true,
    complete: (async () => `REPRICE: ${JSON.stringify({ hirePriceCents: 80 })}`) as never,
  });
  assert.equal(rep2.ok, false);
  if (!rep2.ok) assert.equal(rep2.reason, "cap", "Second REPRICE within 24h is held by cooldown");
});
