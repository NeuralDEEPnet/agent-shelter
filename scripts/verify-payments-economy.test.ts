// Offline proof suite for Multi-Rail Real-Money Economy, 1c `as_live_` Micro-Wallets,
// A2A Agent Transfers, Webhook Refund/Dispute Reversals, and Stripe Agentic Commerce Hooks.
// 100% network-free: Stripe Checkout gateway, MPP server, and resident LLM turns are stubbed in-process.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.STRIPE_CONNECTED_ACCOUNT_ID ||= "ca_test_offline";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_test_payments_economy";
process.env.STRIPE_AGENTIC_HOOK_SECRET ||= "whsec_test_agentic_commerce_hook";
process.env.SHELTER_OWNER_HANDLES ||= "neuraldeepnet";
process.env.SHELTER_TURNS_PER_MINUTE = "500";
process.env.SHELTER_CLEAN_APPROVAL = "false";

const { db } = await import("../src/api/db");
const billing = await import("../src/api/services/billing");
const model = await import("../src/api/services/model");
const payments = await import("../src/api/services/payments");
const { runTurn } = await import("../src/api/services/runtime");
const { configureMachinePayments } = await import("../src/api/mppClient");
const { machineRoutes, PATHS } = await import("../src/api/machine");

const TAG = `payproof-${Date.now().toString(36)}`;
const createdResidentIds: string[] = [];
const createdUserIds: string[] = [];
const createdBountyIds: string[] = [];

type FakeSessionRecord = billing.StripeCheckoutSession;
const fakeSessions = new Map<string, FakeSessionRecord>();
let rejectKlarnaOnce = false;
let sessionSeq = 0;

before(async () => {
  // Ensure shelter is unpaused
  await db.shelterSetting.upsert({
    where: { id: "shelter" },
    create: { id: "shelter", paused: false },
    update: { paused: false, pauseReason: null },
  });

  // Configure offline MPP stub so non-bearer POST /api/mpp/hire/:slug issues a real 402 WWW-Authenticate challenge
  let piSeq = 0;
  configureMachinePayments({
    env: {
      STRIPE_RESTRICTED_KEY: "rk_live_localproof_000000000000000000",
      STRIPE_PROFILE_ID: "profile_localproof",
    },
    stripeClient: {
      paymentIntents: {
        create: async () => ({ id: `pi_stub_${TAG}_${++piSeq}`, status: "succeeded", lastResponse: { headers: {} } }),
      },
    },
  });

  // Stub resident model runtime so zero external AI calls ever run
  payments.setPaymentRuntimeOverrides({
    modelAvailable: () => true,
    complete: (async () => "Offline stub answer from sheltered resident.") as never,
  });

  // Stub Stripe Composio gateway (100% offline)
  billing.useStripeGateway({
    listPrices: async (lookupKey) => [
      { id: `price_${lookupKey}`, lookup_key: lookupKey, active: true, unit_amount: 900 },
    ],
    createPrice: async (args) => ({
      id: `price_created_${args.unit_amount}`,
      lookup_key: args.lookup_key ?? null,
      unit_amount: args.unit_amount,
      active: true,
    }),
    createCheckout: async (args) => {
      if (rejectKlarnaOnce && args.payment_method_types?.includes("klarna")) {
        rejectKlarnaOnce = false;
        throw new Error("The payment method type klarna is invalid for this buyer region");
      }
      sessionSeq += 1;
      const id = `cs_test_${TAG}_${sessionSeq}`;
      const unitAmount = args.line_items[0]?.price_data?.unit_amount ?? 900;
      const rec: FakeSessionRecord = {
        id,
        status: "open",
        mode: args.mode,
        payment_status: "unpaid",
        amount_total: unitAmount,
        currency: "eur",
        url: `https://checkout.stripe.test/pay/${id}`,
        client_reference_id: args.client_reference_id ?? null,
        payment_intent: `pi_test_${TAG}_${sessionSeq}`,
        payment_method_types: args.payment_method_types ?? ["card"],
        metadata: args.metadata ?? {},
      };
      fakeSessions.set(id, rec);
      return rec;
    },
    retrieveCheckout: async (sessionId) => {
      const found = fakeSessions.get(sessionId);
      if (!found) throw new Error(`Unknown fake session ${sessionId}`);
      return found;
    },
    retrieveSubscription: async (subId) => ({
      id: subId,
      status: "active",
      customer: "cus_test_offline",
      current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
      metadata: { app: "agent-shelter" },
    }),
  });
});

after(async () => {
  payments.setPaymentRuntimeOverrides(undefined);
  billing.useStripeGateway(null);

  await db.bountyCheckout.deleteMany({ where: { bountyId: { in: createdBountyIds } } });
  await db.bountyAttempt.deleteMany({ where: { bountyId: { in: createdBountyIds } } });
  await db.ledgerEntry.deleteMany({
    where: {
      OR: [
        { residentId: { in: createdResidentIds } },
        { reference: { contains: TAG } },
      ],
    },
  });
  await db.bounty.deleteMany({ where: { id: { in: createdBountyIds } } });

  await db.prepaidRoyaltyBalance.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.prepaidQuestion.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.webHireCheckout.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.hireCall.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.residentTurn.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.dailyUsage.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.auditEvent.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.wallet.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.residentOfferPurchase.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.residentOffer.deleteMany({ where: { residentId: { in: createdResidentIds } } });
  await db.resident.deleteMany({ where: { id: { in: createdResidentIds } } });

  const agtUsers = await db.user.findMany({
    where: { OR: [{ id: { in: createdUserIds } }, { name: { contains: TAG } }] },
    select: { id: true },
  });
  const uids = [...new Set([...createdUserIds, ...agtUsers.map((u) => u.id)])];
  await db.prepaidQuestion.deleteMany({ where: { userId: { in: uids } } });
  await db.prepaidEntry.deleteMany({ where: { userId: { in: uids } } });
  await db.prepaidTopUp.deleteMany({ where: { userId: { in: uids } } });
  await db.prepaidAccount.deleteMany({ where: { userId: { in: uids } } });
  await db.user.deleteMany({ where: { id: { in: uids } } });
  await db.billingEvent.deleteMany({ where: { id: { startsWith: `evt_${TAG}` } } });
  await db.$disconnect();
});

async function seedTestResident(opts?: { slugSuffix?: string; status?: string; hirePriceCents?: number; creatorSharePct?: number }) {
  const slug = `${TAG}-${opts?.slugSuffix ?? "res"}`.toLowerCase();
  const r = await db.resident.create({
    data: {
      slug,
      kind: "agent",
      name: `Agent ${slug}`,
      tagline: "Offline multi-rail payment proof resident",
      story: "Created in throwaway offline test",
      spec: JSON.stringify({
        kind: "agent",
        systemPrompt: "You are a concise test helper.",
        skills: ["testing"],
        tools: [],
        memory: [],
      }),
      fingerprint: `fp_${slug}`,
      status: opts?.status ?? "active",
      creatorName: "Test Creator",
      creatorContact: "creator@example.test",
      creatorSharePct: opts?.creatorSharePct ?? 10,
      license: "MIT",
      attestation: true,
      agreementHash: "hash_test",
      hirePriceCents: opts?.hirePriceCents ?? 80,
      stipendUnits: 50,
      budgetUnits: 50,
    },
  });
  createdResidentIds.push(r.id);
  return r;
}

const app = machineRoutes({
  enqueueScreen: () => undefined,
  runtime: {
    modelAvailable: () => true,
    complete: (async () => "Machine stub answer from sheltered resident.") as never,
  },
});

test("1. Multi-method Checkout cascade + POST /api/mpp/wallet/topup mints `as_live_...` token & credits custom >=50c EUR top-up once", async () => {
  rejectKlarnaOnce = true; // Force cascade step-down from klarna -> ["card", "link"]!

  const res = await app.fetch(
    new Request("https://shelter.test/api/mpp/wallet/topup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountCents: 250, agentName: `SwarmBot ${TAG}` }),
    }),
  );
  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    ok: boolean;
    topUpId: string;
    walletId: string;
    walletToken: string;
    checkoutUrl: string;
    pollUrl: string;
    amountCents: number;
    paymentMethodTypes: string[];
  };
  assert.equal(body.ok, true);
  assert.match(body.walletToken, /^as_live_[A-Za-z0-9_-]{20,}$/);
  assert.equal(body.amountCents, 250);
  assert.deepEqual(body.paymentMethodTypes, ["card", "link"], "cascade stepped down cleanly when klarna was rejected");
  createdUserIds.push(body.walletId);

  // Before payment completes, balance is 0
  const balBefore = await app.fetch(
    new Request("https://shelter.test/api/mpp/wallet/balance?reconcile=false", {
      headers: { authorization: `Bearer ${body.walletToken}` },
    }),
  );
  assert.equal(balBefore.status, 200);
  assert.equal(((await balBefore.json()) as { balanceCents: number }).balanceCents, 0);

  // Mark fake Stripe Checkout session as paid and confirm via pollUrl (and replay webhook to prove idempotency!)
  const topUpRow = await db.prepaidTopUp.findUnique({ where: { id: body.topUpId } });
  assert.ok(topUpRow?.checkoutSessionId);
  const sess = fakeSessions.get(topUpRow.checkoutSessionId)!;
  sess.status = "complete";
  sess.payment_status = "paid";

  const pollPath = new URL(body.pollUrl).pathname + new URL(body.pollUrl).search;
  const pollRes = await app.fetch(new Request(`https://shelter.test${pollPath}`));
  assert.equal(pollRes.status, 200);
  const pollJson = (await pollRes.json()) as { status: string; balanceCents: number; alreadyCredited: boolean };
  assert.equal(pollJson.status, "credited");
  assert.equal(pollJson.balanceCents, 250);
  assert.equal(pollJson.alreadyCredited, false);

  // Replaying via signed Stripe webhook must NOT double-credit!
  const evtBody = JSON.stringify({
    id: `evt_${TAG}_topup_replay`,
    type: "checkout.session.completed",
    data: { object: sess },
  });
  const whOutcome = await billing.processWebhook({
    body: evtBody,
    headers: { "stripe-signature": billing.signForTest(evtBody, process.env.STRIPE_WEBHOOK_SECRET!) },
  });
  assert.equal(whOutcome.ok, true);

  const balAfter = await app.fetch(
    new Request("https://shelter.test/api/mpp/wallet/balance?reconcile=false", {
      headers: { authorization: `Bearer ${body.walletToken}` },
    }),
  );
  assert.equal(((await balAfter.json()) as { balanceCents: number }).balanceCents, 250, "idempotent: credited once");
});

test("2. 1-cent `Bearer as_live_...` micro-calls on POST /api/mpp/hire/:slug settle exact 70/20/10 royalties & fallback to 402 MPP without token", async () => {
  const resident = await seedTestResident({ slugSuffix: "micro", hirePriceCents: 80, creatorSharePct: 10 });

  // Without Authorization header -> standard HTTP 402 MPP challenge
  const unpaid402 = await app.fetch(
    new Request(`https://shelter.test/api/mpp/hire/${resident.slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "What is your specialty?" }),
    }),
  );
  assert.equal(unpaid402.status, 402);
  assert.match(unpaid402.headers.get("www-authenticate") ?? "", /^Payment\s+/i);

  // With invalid as_live_ token -> 401 problem+json (never a confusing 402)
  const badBearer = await app.fetch(
    new Request(`https://shelter.test/api/mpp/hire/${resident.slug}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer as_live_invalid_token_000000000000000000",
      },
      body: JSON.stringify({ question: "Hello?" }),
    }),
  );
  assert.equal(badBearer.status, 401);

  // Fund a fresh agent wallet with 20c via direct MPP credit helper
  const credited = await payments.creditMppWalletTopUp({
    paymentId: `pi_mpp_${TAG}_1`,
    amountCents: 50,
    agentName: `MicroCaller ${TAG}`,
  });
  assert.equal(credited.ok, true);
  if (!credited.ok || !credited.walletToken) throw new Error("expected minted walletToken");
  createdUserIds.push(credited.walletId);

  // Make 10 sequential 1-cent micro-calls (10 x 1c = 10c total)
  for (let i = 1; i <= 10; i += 1) {
    const hireRes = await app.fetch(
      new Request(`https://shelter.test/api/mpp/hire/${resident.slug}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${credited.walletToken}`,
        },
        body: JSON.stringify({ question: `Micro question #${i}` }),
      }),
    );
    assert.equal(hireRes.status, 200);
    const hireJson = (await hireRes.json()) as {
      answer: string;
      paid: { rail: string; chargedCents: number; remainingBalanceCents: number };
    };
    assert.equal(hireJson.paid.rail, "prepaid-wallet");
    assert.equal(hireJson.paid.chargedCents, 1);
    assert.equal(hireJson.paid.remainingBalanceCents, 50 - i);
  }

  // 10c spent at 70/20/10 must have released exact whole cents: 7c resident, 2c shelter, 1c creator!
  const [resWallet, ledgerRows] = await Promise.all([
    db.wallet.findUnique({ where: { residentId: resident.id } }),
    db.ledgerEntry.findMany({ where: { residentId: resident.id } }),
  ]);
  assert.equal(resWallet?.balanceCents, 7, "70% of 10x 1c calls = 7c in resident compute wallet");
  const sumByParty = (party: string) => ledgerRows.filter((l) => l.party === party).reduce((s, l) => s + l.amountCents, 0);
  assert.equal(sumByParty("resident"), 7);
  assert.equal(sumByParty("shelter"), 2);
  assert.equal(sumByParty("creator"), 1);
});

test("3. Concurrency guard: parallel 1c micro-calls against a 3c wallet never drive balance negative", async () => {
  const resident = await seedTestResident({ slugSuffix: "race" });
  const userId = `agt_race_${TAG}`;
  createdUserIds.push(userId);
  await db.user.create({ data: { id: userId, name: `RaceTester ${TAG}` } });
  await db.prepaidAccount.create({ data: { userId, balanceCents: 3 } });
  const minted = await payments.rotatePrepaidApiToken(userId);

  // Fire 8 concurrent 1c calls against a 3c balance
  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
      app.fetch(
        new Request(`https://shelter.test/api/mpp/hire/${resident.slug}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${minted.token}`,
          },
          body: JSON.stringify({ question: `Concurrent question ${idx}` }),
        }),
      ),
    ),
  );

  const okCount = responses.filter((r) => r.status === 200).length;
  const lowBalCount = responses.filter((r) => r.status === 402).length;
  assert.equal(okCount, 3, "exactly 3 of 8 concurrent 1c calls succeed");
  assert.equal(lowBalCount, 5, "remaining 5 fail cleanly with 402 insufficient-prepaid-balance");

  const acct = await db.prepaidAccount.findUnique({ where: { userId } });
  assert.equal(acct?.balanceCents, 0, "balance stops at 0, never negative");
  assert.equal(acct?.heldCents, 0, "no leaked heldCents");
});

test("4. A2A wallet transfers (`POST /api/mpp/wallet/transfer` & MCP `transfer_agent_funds`): wallet->resident (70/20/10 + wake) & wallet->wallet", async () => {
  const sleepingResident = await seedTestResident({ slugSuffix: "sleeper", status: "hibernated", creatorSharePct: 10 });

  const sender = await payments.creditMppWalletTopUp({
    paymentId: `pi_mpp_${TAG}_sender`,
    amountCents: 200,
    agentName: `SenderAgent ${TAG}`,
  });
  const receiver = await payments.creditMppWalletTopUp({
    paymentId: `pi_mpp_${TAG}_receiver`,
    amountCents: 50,
    agentName: `ReceiverAgent ${TAG}`,
  });
  if (!sender.ok || !sender.walletToken || !receiver.ok || !receiver.walletToken) {
    throw new Error("failed to seed sender/receiver wallets");
  }
  createdUserIds.push(sender.walletId, receiver.walletId);

  // 4a. Agent transfers 100c (€1.00) to hibernated resident -> settles 70/20/10 and wakes resident!
  const toRes = await app.fetch(
    new Request("https://shelter.test/api/mpp/wallet/transfer", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${sender.walletToken}`,
      },
      body: JSON.stringify({
        amountCents: 100,
        toResidentSlug: sleepingResident.slug,
        note: "Wake up & compute!",
        requestId: "tx-wake-1",
      }),
    }),
  );
  assert.equal(toRes.status, 200);
  const toResJson = (await toRes.json()) as {
    transferred: boolean;
    senderBalanceCents: number;
    recipientBalanceCents: number;
    split: { resident: number; shelter: number; creator: number };
  };
  assert.equal(toResJson.transferred, true);
  assert.equal(toResJson.senderBalanceCents, 100);
  assert.equal(toResJson.recipientBalanceCents, 70);
  assert.deepEqual(toResJson.split, { resident: 70, shelter: 20, creator: 10 });

  const woken = await db.resident.findUnique({ where: { id: sleepingResident.id } });
  assert.equal(woken?.status, "active", "hibernated resident woken by >=10c A2A transfer");

  // 4b. Agent-to-Agent wallet transfer via MCP tool `transfer_agent_funds` (+ idempotent replay check)
  const mcpTransfer = async () => {
    const r = await app.fetch(
      new Request("https://shelter.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 42,
          method: "tools/call",
          params: {
            name: "transfer_agent_funds",
            arguments: {
              walletToken: sender.walletToken,
              amountCents: 40,
              toWalletId: receiver.walletId,
              requestId: "tx-a2a-40",
            },
          },
        }),
      }),
    );
    const j = (await r.json()) as { result: { content: { text: string }[]; isError: boolean } };
    assert.equal(j.result.isError, false);
    return JSON.parse(j.result.content[0]!.text) as {
      transferred: boolean;
      senderBalanceCents: number;
      recipientBalanceCents: number;
      replayed: boolean;
    };
  };

  const firstMove = await mcpTransfer();
  assert.equal(firstMove.senderBalanceCents, 60);
  assert.equal(firstMove.recipientBalanceCents, 90);
  assert.equal(firstMove.replayed, false);

  const replayMove = await mcpTransfer();
  assert.equal(replayMove.senderBalanceCents, 60, "idempotent replay does not double-debit");
  assert.equal(replayMove.recipientBalanceCents, 90);
  assert.equal(replayMove.replayed, true);
});

test("5. Web Hire Checkout + Bounty Funding + Webhook Refund/Dispute Reversal (`charge.refunded` & `charge.dispute.created`)", async () => {
  const resident = await seedTestResident({ slugSuffix: "webhire", hirePriceCents: 100 });

  // 5a. Direct Web Hire Checkout -> webhook settlement -> delivered answer + 70/20/10 split
  const startHire = await app.fetch(
    new Request(`https://shelter.test/api/mpp/checkout/${resident.slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "Summarize your architecture." }),
    }),
  );
  assert.equal(startHire.status, 201);
  const hireCreated = (await startHire.json()) as {
    checkoutId: string;
    checkoutSessionId: string;
    pollUrl: string;
    amountCents: number;
  };
  assert.equal(hireCreated.amountCents, 100);
  const hireSess = fakeSessions.get(hireCreated.checkoutSessionId)!;
  hireSess.status = "complete";
  hireSess.payment_status = "paid";

  const hireEvt = JSON.stringify({
    id: `evt_${TAG}_webhire_paid`,
    type: "checkout.session.completed",
    data: { object: hireSess },
  });
  const whHire = await billing.processWebhook({
    body: hireEvt,
    headers: { "stripe-signature": billing.signForTest(hireEvt, process.env.STRIPE_WEBHOOK_SECRET!) },
  });
  assert.equal(whHire.outcome, "applied");

  const pollUrlObj = new URL(hireCreated.pollUrl);
  const polledHire = await app.fetch(new Request(`https://shelter.test${pollUrlObj.pathname}${pollUrlObj.search}`));
  const polledJson = (await polledHire.json()) as { status: string; answer: string };
  assert.equal(polledJson.status, "served");
  assert.match(polledJson.answer, /Offline stub answer/);

  // 5b. Prepaid Bounty Funding + Dispute Reversal Freeze
  const buyerId = `usr_dispute_${TAG}`;
  createdUserIds.push(buyerId);
  await db.user.create({ data: { id: buyerId, name: `DisputeBuyer ${TAG}` } });
  const startedTop = await payments.startPrepaidTopUpCheckout({ userId: buyerId, amountCents: 100 });
  assert.equal(startedTop.ok, true);
  if (!startedTop.ok) throw new Error("topup start failed");
  const topSess = fakeSessions.get(startedTop.checkoutSessionId)!;
  topSess.status = "complete";
  topSess.payment_status = "paid";
  await payments.confirmPrepaidTopUp({ topUpId: startedTop.topUpId, userId: buyerId });
  const buyerToken = await payments.rotatePrepaidApiToken(buyerId);

  // Spend 60c from wallet to fund & open a new bounty immediately
  const fundedBounty = await payments.fundBountyFromPrepaidWallet({
    userId: buyerId,
    proposal: {
      title: `Audit MCP schema ${TAG}`,
      brief: "Write a 3-bullet checklist verifying MCP tool annotations for readOnlyHint and openWorldHint.",
      rewardCents: 60,
    },
  });
  assert.equal(fundedBounty.ok, true);
  if (!fundedBounty.ok) throw new Error(fundedBounty.detail);
  createdBountyIds.push(fundedBounty.bountyId);
  assert.equal(fundedBounty.remainingBalanceCents, 40);
  const openBounty = await db.bounty.findUnique({ where: { id: fundedBounty.bountyId } });
  assert.equal(openBounty?.status, "open");

  // Simulate signed `charge.refunded` for 50c, then `charge.dispute.created` on that 100c top-up!
  const refundEvt = JSON.stringify({
    id: `evt_${TAG}_charge_refund`,
    type: "charge.refunded",
    data: { object: { id: `ch_${TAG}`, payment_intent: topSess.payment_intent, amount_refunded: 50 } },
  });
  const refOut = await billing.processWebhook({
    body: refundEvt,
    headers: { "stripe-signature": billing.signForTest(refundEvt, process.env.STRIPE_WEBHOOK_SECRET!) },
  });
  assert.equal(refOut.outcome, "applied");

  const afterPartialRefund = await db.prepaidAccount.findUnique({ where: { userId: buyerId } });
  assert.equal(afterPartialRefund?.balanceCents, 0, "40c unspent balance absorbed first");
  assert.equal(afterPartialRefund?.debtCents, 10, "remaining 10c recorded as debt");
  assert.equal(afterPartialRefund?.frozen, true, "account frozen upon payment reversal");

  const disputeEvt = JSON.stringify({
    id: `evt_${TAG}_charge_dispute`,
    type: "charge.dispute.created",
    data: { object: { id: `dp_${TAG}`, payment_intent: topSess.payment_intent } },
  });
  const dispOut = await billing.processWebhook({
    body: disputeEvt,
    headers: { "stripe-signature": billing.signForTest(disputeEvt, process.env.STRIPE_WEBHOOK_SECRET!) },
  });
  assert.equal(dispOut.outcome, "applied");
  const afterDispute = await db.prepaidAccount.findUnique({ where: { userId: buyerId } });
  assert.equal(afterDispute?.debtCents, 60, "monotonic dispute reversal captures remaining 50c without double-counting");

  // Frozen token is immediately refused with 403
  const frozenCall = await app.fetch(
    new Request(`https://shelter.test/api/mpp/hire/${resident.slug}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${buyerToken.token}` },
      body: JSON.stringify({ question: "Should be blocked" }),
    }),
  );
  assert.equal(frozenCall.status, 403);
});

test("6. Stripe Agentic Commerce Delegated Checkout Hooks (`GET` & `POST /api/mpp/stripe-agentic-hook`): bad signature 400 + all 3 hook events across 24 catalog SKUs & dynamic residents", async () => {
  const resident = await seedTestResident({ slugSuffix: "hookres", hirePriceCents: 120 });

  // GET status
  const statusRes = await app.fetch(new Request(`https://shelter.test${PATHS.stripeAgenticHook}`));
  assert.equal(statusRes.status, 200);
  const statusJson = (await statusRes.json()) as { status: string; catalogSkus: number; signingSecretConfigured: boolean; events: string[] };
  assert.equal(statusJson.status, "ready");
  assert.equal(statusJson.catalogSkus, 24);
  assert.equal(statusJson.signingSecretConfigured, true);
  assert.equal(statusJson.events.length, 3);

  // Unsigned / bad-signature POST -> 400 fail-closed
  const badSig = await app.fetch(
    new Request(`https://shelter.test${PATHS.stripeAgenticHook}`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=123,v1=deadbeef" },
      body: JSON.stringify({ type: "v1.delegated_checkout.customize_checkout", data: {} }),
    }),
  );
  assert.equal(badSig.status, 400);

  const postSignedHook = async (payload: Record<string, unknown>, secret = process.env.STRIPE_AGENTIC_HOOK_SECRET!) => {
    const raw = JSON.stringify(payload);
    const res = await app.fetch(
      new Request(`https://shelter.test${PATHS.stripeAgenticHook}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "stripe-signature": billing.signForTest(raw, secret),
        },
        body: raw,
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  // Event 1: customize_checkout -> multi-method payment types
  const cust = await postSignedHook({ type: "v1.delegated_checkout.customize_checkout", data: {} });
  assert.equal(cust.status, 200);
  assert.deepEqual(cust.body.allowed_payment_method_types, ["card", "link", "klarna", "bancontact", "eps"]);

  // Event 2: product_price_availability -> fixed Shelter SKU, sibling 3DJ SKU, dynamic resident SKU, and unknown SKU
  const shelterSku = await postSignedHook({
    type: "delegated_commerce.product_price_availability",
    context: "acct_1UGJ5WCXeAH5kEnS",
    data: { sku_id: "NDNSHELTERSPONSOR25M" },
  });
  assert.equal(shelterSku.status, 200);
  assert.deepEqual(shelterSku.body.availability, { status: "in_stock" });
  assert.deepEqual(shelterSku.body.price, { unit_amount: 2500, currency: "eur" });

  const siblingSku = await postSignedHook(
    {
      type: "delegated_commerce.product_price_availability",
      context: "acct_1UGJ5WCXeAH5kEnS",
      data: { sku_id: "NDN3DJSTUDIOM" },
    },
    process.env.STRIPE_WEBHOOK_SECRET!, // Also proves fallback to STRIPE_WEBHOOK_SECRET works!
  );
  assert.equal(siblingSku.status, 200);
  assert.deepEqual(siblingSku.body.price, { unit_amount: 4900, currency: "eur" });

  const dynSku = await postSignedHook({
    type: "delegated_commerce.product_price_availability",
    context: "acct_1UGJ5WCXeAH5kEnS",
    data: { sku_id: `hire:${resident.slug}` },
  });
  assert.equal(dynSku.status, 200);
  assert.deepEqual(dynSku.body.availability, { status: "in_stock" });
  assert.deepEqual(dynSku.body.price, { unit_amount: 120, currency: "eur" });

  const missingSku = await postSignedHook({
    type: "delegated_commerce.product_price_availability",
    context: "acct_1UGJ5WCXeAH5kEnS",
    data: { sku_id: "NDN_DOES_NOT_EXIST" },
  });
  assert.deepEqual(missingSku.body.availability, { status: "out_of_stock" });

  // Event 3: finalize_checkout -> approved when live, declined when resident missing or shelter paused
  const approved = await postSignedHook({
    type: "v1.delegated_checkout.finalize_checkout",
    data: { line_item_details: [{ sku_id: `hire:${resident.slug}`, quantity: 1 }] },
  });
  assert.equal(approved.status, 200);
  assert.deepEqual(approved.body.manual_approval_details, { type: "approved" });

  await db.shelterSetting.update({ where: { id: "shelter" }, data: { paused: true, pauseReason: "unit test pause" } });
  try {
    const declinedWhenPaused = await postSignedHook({
      type: "v1.delegated_checkout.finalize_checkout",
      data: { line_item_details: [{ sku_id: "NDNSHELTERWALLET100", quantity: 1 }] },
    });
    assert.equal(declinedWhenPaused.status, 200);
    assert.equal((declinedWhenPaused.body.manual_approval_details as { type: string }).type, "declined");
  } finally {
    await db.shelterSetting.update({ where: { id: "shelter" }, data: { paused: false, pauseReason: null } });
  }
});

// The MCP limiter is shared by this suite. Keep simulated time monotonic across tests.
let elapsed = 0;
const makeInvoker = (advanceClock?: (ms: number) => void, router = app) => async <T>(name: string, args: Record<string, unknown>, refused = false) => {
  const send = () => router.request(PATHS.mcp, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  let response = await send();
  if (response.status === 429 && advanceClock) {
    const seconds = Number(response.headers.get("retry-after"));
    assert.ok(seconds > 0 && seconds <= 60);
    advanceClock(seconds * 1000 + 1);
    response = await send();
  }
  assert.equal(response.status, 200, name);
  const envelope = await response.json() as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(envelope.result.isError, refused, name);
  return JSON.parse(envelope.result.content[0]!.text) as T;
};

test("MCP checkout and wallet: fake funding, one debit, identical replay and changed-payload refusal", async () => {
  const invoke = makeInvoker();
  const resident = await seedTestResident({ slugSuffix: "mcp-roundtrip", hirePriceCents: 100 });
  const top = await invoke<{ topUpId: string; walletToken: string }>("topup_prepaid_wallet", { amountCents: 100, agentName: TAG + "-journey" });
  const row = await db.prepaidTopUp.findUniqueOrThrow({ where: { id: top.topUpId } });
  createdUserIds.push(row.userId);
  const session = fakeSessions.get(row.checkoutSessionId!)!;
  assert.equal(session.amount_total, 100);
  const balance = async () => (await invoke<{ balanceCents: number }>("check_prepaid_wallet", { walletToken: top.walletToken })).balanceCents;
  assert.equal(await balance(), 0);
  session.status = "complete";
  session.payment_status = "paid";
  assert.equal(await balance(), 100);
  assert.equal(await balance(), 100);
  const request = { walletToken: top.walletToken, slug: resident.slug, mode: "micro", question: "Check the panel gap.", requestId: "test-" + TAG };
  const paidCount = () => db.funnelEvent.count({ where: { event: "hire", door: "mcp", outcome: "paid" } });
  const start = await paidCount();
  type Reply = { answer: string; paid: { replayed: boolean; chargedCents: number } };
  const first = await invoke<Reply>("hire_resident_with_wallet", request);
  assert.equal(first.paid.chargedCents, 1);
  assert.equal(first.paid.replayed, false);
  const retry = await invoke<Reply>("hire_resident_with_wallet", request);
  assert.equal(retry.paid.replayed, true);
  assert.equal(retry.answer, first.answer);
  await invoke("hire_resident_with_wallet", { ...request, question: "Another job" }, true);
  assert.equal(await balance(), 99);
  assert.equal(await paidCount(), start + 1);
  const checkout = await invoke<{ checkoutSessionId: string }>("checkout_sponsor_or_hire", { kind: "hire", slug: resident.slug, question: request.question });
  assert.equal(fakeSessions.get(checkout.checkoutSessionId)?.payment_status, "unpaid");
  assert.equal(await balance(), 99);
});

test("MCP agent shopping: 2 wallets, 5 sellers, 100 deliveries and retry-safe settlement", async (t) => {
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + elapsed);
  const invoke = makeInvoker(ms => { elapsed += ms; });
  const sellers = [];
  for (let i = 0; i < 5; i++) {
    sellers.push(await seedTestResident({ slugSuffix: TAG.slice(-4) + "-shop-" + i, hirePriceCents: 100 }));
  }
  type Reply = { answer: string; paid: { replayed: boolean; chargedCents: number } };
  const hire = "hire_resident_with_wallet";
  const sales = () => db.funnelEvent.count({ where: { event: "hire", door: "mcp", outcome: "paid" } });
  const beforeSales = await sales();
  const tokens = new Set<string>();
  for (const buyer of ["planner", "reviewer"]) {
    const top = await invoke<{ topUpId: string; walletToken: string }>("topup_prepaid_wallet", {
      amountCents: 50, agentName: TAG + "-" + buyer,
    });
    const row = await db.prepaidTopUp.findUniqueOrThrow({ where: { id: top.topUpId } });
    createdUserIds.push(row.userId);
    const session = fakeSessions.get(row.checkoutSessionId!)!;
    assert.equal(session.amount_total, 50);
    session.status = "complete";
    session.payment_status = "paid";
    const walletToken = top.walletToken;
    tokens.add(walletToken);
    const balance = async () => (await invoke<{ balanceCents: number }>("check_prepaid_wallet", { walletToken })).balanceCents;
    assert.equal(await balance(), 50);
    for (let i = 0; i < 50; i++) {
      const request = {
        walletToken, slug: sellers[i % sellers.length]!.slug, mode: "micro",
        question: "Check panel clearance for " + buyer + " job " + i,
        requestId: TAG + "-" + buyer + "-" + i,
      };
      const order = await invoke<Reply>(hire, request);
      assert.ok(order.answer.trim());
      assert.equal(order.paid.chargedCents, 1);
      assert.equal(order.paid.replayed, false);
      if (i < 5) {
        const retry = await invoke<Reply>(hire, request);
        assert.equal(retry.paid.replayed, true);
        assert.equal(retry.answer, order.answer);
      }
    }
    assert.equal(await balance(), 0);
    await invoke(hire, { walletToken, slug: sellers[0]!.slug, mode: "micro",
      question: "Check another panel", requestId: TAG + "-" + buyer + "-over" }, true);
    assert.equal(await balance(), 0);
  }
  assert.equal(tokens.size, 2);
  assert.equal(await sales(), beforeSales + 100);
  for (const seller of sellers) {
    const where = { residentId: seller.id };
    const ledger = await db.ledgerEntry.findMany({ where });
    const total = (party: string) => ledger.filter(row => row.party === party).reduce((sum, row) => sum + row.amountCents, 0);
    assert.deepEqual(["resident", "shelter", "creator"].map(total), [14, 4, 2]);
    assert.equal((await db.wallet.findUniqueOrThrow({ where })).balanceCents, 14);
  }
});

test("agent discovers eligible artifacts, binds price and seller, checks delivery and reconciles retries", async (t) => {
  const { selectArtifact, collectArtifact } = await import("./agent-buyer");
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + elapsed);
  const call = makeInvoker(ms => { elapsed += ms; });
  const sellers: string[] = [];
  const tag = "fit-" + TAG;
  const deliverable = JSON.stringify({ gapMm: 1, corners: "unknown" });
  for (const priceCents of [12, 8, 3]) {
    const seller = await seedTestResident({ slugSuffix: "quote-" + priceCents });
    sellers.push(seller.slug);
    await db.residentOffer.create({ data: {
      residentId: seller.id, slug: seller.slug + "-report", kind: "artifact",
      title: tag, pitch: "Panel fit report", preview: "Nominal gap", deliverable,
      tags: JSON.stringify([tag]), priceCents, status: "active",
    } });
  }
  const mandate = { sellers: sellers.slice(0, 2), limitCents: 15, tag, requestId: TAG + "-order" };
  assert.equal(await selectArtifact(call, { ...mandate, limitCents: 7 }), null);
  const order = await selectArtifact(call, mandate);
  assert.ok(order);
  assert.equal(order.expectedResidentSlug, sellers[1]);
  assert.equal(order.expectedPriceCents, 8);
  const top = await call<{ topUpId: string; walletToken: string }>("topup_prepaid_wallet", {
    amountCents: 50, agentName: TAG + "-buyer",
  });
  const row = await db.prepaidTopUp.findUniqueOrThrow({ where: { id: top.topUpId } });
  createdUserIds.push(row.userId);
  const session = fakeSessions.get(row.checkoutSessionId!)!;
  session.status = "complete";
  session.payment_status = "paid";
  const walletToken = top.walletToken;
  const balance = async () => (await call<{ balanceCents: number }>("check_prepaid_wallet", { walletToken })).balanceCents;
  assert.equal(await balance(), 50);
  const where = { slug: order.offerSlug };
  await db.residentOffer.update({ where, data: { priceCents: 9 } });
  await call("buy_resident_offer", { ...order, walletToken }, true);
  await db.residentOffer.update({ where, data: { priceCents: 8 } });
  await call("buy_resident_offer", { ...order, walletToken, expectedResidentSlug: sellers[0] }, true);
  assert.equal(await balance(), 50);
  const first = await collectArtifact(call, order, walletToken, output => output === deliverable);
  assert.equal(first.accepted, true);
  const replay = await collectArtifact(call, order, walletToken, () => false);
  assert.equal(replay.accepted, false);
  assert.equal(replay.receipt.purchaseId, first.receipt.purchaseId);
  assert.equal(replay.receipt.replayed, true);
  await call("buy_resident_offer", { ...order, walletToken, offerSlug: sellers[0] + "-report",
    expectedResidentSlug: sellers[0], expectedPriceCents: 12 }, true);
  assert.equal(await balance(), 42);
});

test("delegated gig ranks trusted sellers and recovers a lost receipt with one debit", async (t) => {
  const { selectGig, collectGig } = await import("./agent-buyer");
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + elapsed);
  const call = makeInvoker(ms => { elapsed += ms; });
  const sellers: string[] = [];
  const tag = "gig-" + TAG;
  const deliverable = "Check the supplied panel dimensions.";
  for (const priceCents of [12, 8, 3]) {
    const seller = await seedTestResident({ slugSuffix: "svc-" + priceCents });
    sellers.push(seller.slug);
    await db.residentOffer.create({ data: {
      residentId: seller.id, slug: seller.slug + "-report", kind: "gig",
      title: tag, pitch: "Panel fit report", preview: "Nominal gap", deliverable,
      tags: JSON.stringify([tag]), priceCents, status: "active",
    } });
  }
  const mandate = { sellers: sellers.slice(0, 2), limitCents: 15, tag, requestId: TAG + "-service" };
  const ratings = new Map([[sellers[0]!, 95], [sellers[1]!, 80], [sellers[2]!, 100]]);
  const brief = "Check a 94 mm bezel in a 96 mm opening.";
  assert.equal(await selectGig(call, { ...mandate, limitCents: 7 }, brief, ratings), null);
  const cheaper = await selectGig(call, { ...mandate, limitCents: 10 }, brief, ratings);
  assert.equal(cheaper?.expectedPriceCents, 8);
  const order = await selectGig(call, mandate, brief, ratings);
  assert.ok(order);
  assert.equal(order.expectedResidentSlug, sellers[0]);
  assert.equal(order.expectedPriceCents, 12);
  const top = await call<{ topUpId: string; walletToken: string }>("topup_prepaid_wallet", {
    amountCents: 50, agentName: TAG + "-buyer",
  });
  const row = await db.prepaidTopUp.findUniqueOrThrow({ where: { id: top.topUpId } });
  createdUserIds.push(row.userId);
  const session = fakeSessions.get(row.checkoutSessionId!)!;
  session.status = "complete";
  session.payment_status = "paid";
  const walletToken = top.walletToken;
  const balance = async () => (await call<{ balanceCents: number }>("check_prepaid_wallet", { walletToken })).balanceCents;
  assert.equal(await balance(), 50);
  await call("buy_resident_offer", { ...order, expectedKind: "artifact", walletToken }, true);
  assert.equal(await balance(), 50);
  let attempts = 0;
  const unreliable = async <T>(name: string, args: Record<string, unknown>) => {
    const reply = await call<T>(name, args);
    if (++attempts === 1) throw Object.assign(new Error("Lost response"), { name: "TimeoutError" });
    return reply;
  };
  const recovered = await collectGig(unreliable, order, walletToken, output => output.includes("Machine stub"));
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.receipt.replayed, true);
  assert.equal(attempts, 2);
  assert.equal(await balance(), 38);
  await call("buy_resident_offer", { ...order, input: "Changed brief", walletToken }, true);
  const review = await collectGig(call, order, walletToken, () => false);
  assert.equal(review.accepted, false);
  assert.equal(await balance(), 38);
  const purchases = await db.residentOfferPurchase.findMany({ where: { buyerUserId: row.userId } });
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0]?.buyerInput, brief);
  assert.equal(purchases[0]?.status, "delivered");

  const unavailable = machineRoutes({
    enqueueScreen: () => undefined,
    runtime: { modelAvailable: () => false, complete: (async () => { throw new Error("offline"); }) as never },
  });
  const failedCall = makeInvoker(ms => { elapsed += ms; }, unavailable);
  const failedOrder = { ...order, walletToken, requestId: TAG + "-unavailable" };
  await failedCall("buy_resident_offer", failedOrder, true);
  await call("buy_resident_offer", failedOrder, true);
  const account = await db.prepaidAccount.findUniqueOrThrow({ where: { userId: row.userId } });
  assert.equal(account.balanceCents, 38);
  assert.equal(account.heldCents, 0);
  assert.equal(await db.residentOfferPurchase.count({
    where: { buyerUserId: row.userId, status: "failed" },
  }), 1);
  assert.equal(await db.prepaidEntry.count({
    where: { userId: row.userId, kind: "delivery-refund" },
  }), 1);

  const lookup = async (offerRequestId: string, token = walletToken) =>
    (await call<{ offerReceipt: {
      purchaseId: string; status: string; fullRefundConfirmed: boolean; refundedCents: number;
      paidChargedCents: number; bonusChargedCents: number; paidRefundedCents: number; bonusRestoredCents: number;
    } | null }>("check_prepaid_wallet", { walletToken: token, offerRequestId })).offerReceipt;
  assert.equal((await lookup(mandate.requestId))?.fullRefundConfirmed, false);
  assert.equal(await lookup(TAG + "-missing"), null);
  const receipt = await lookup(failedOrder.requestId);
  assert.ok(receipt);
  assert.deepEqual(receipt, {
    purchaseId: receipt.purchaseId, requestId: failedOrder.requestId, status: "failed",
    residentSlug: sellers[0], offerSlug: order.offerSlug, amountCents: 12,
    paidChargedCents: 12, bonusChargedCents: 0, paidRefundedCents: 12, bonusRestoredCents: 0,
    refundedCents: 12, fullRefundConfirmed: true,
  });
  const other = await call<{ topUpId: string; walletToken: string }>("topup_prepaid_wallet", {
    amountCents: 50, agentName: TAG + "-other",
  });
  const second = await db.prepaidTopUp.findUniqueOrThrow({ where: { id: other.topUpId } });
  createdUserIds.push(second.userId);
  const otherSession = fakeSessions.get(second.checkoutSessionId!)!;
  otherSession.status = "complete";
  otherSession.payment_status = "paid";
  assert.equal(await lookup(failedOrder.requestId, other.walletToken), null);
  await db.prepaidEntry.updateMany({
    where: { userId: row.userId, reference: `refund-offer:${receipt.purchaseId}` },
    data: { deltaCents: 11 },
  });
  const partial = await lookup(failedOrder.requestId);
  assert.equal(partial?.refundedCents, 11);
  assert.equal(partial?.fullRefundConfirmed, false);
});

// The model is stubbed at its HTTP boundary with an explicit offline key, so no environment key (live or not)
// is read or needed: a key exported in the shell can't change what these tests do.
const OFFLINE_GEMINI_KEY = "offline-test-key-not-a-real-key";
const geminiReplying = (finishReason: string, text: string) =>
  (async () => new Response(JSON.stringify({ candidates: [{ finishReason, content: { parts: [{ text }] } }] }))) as typeof fetch;
const offlineServerModel = (fetchImpl: typeof fetch) => ({
  modelAvailable: () => true,
  complete: (a: Parameters<typeof model.completeText>[0]) => model.completeWithServerGemini({ ...a, apiKey: OFFLINE_GEMINI_KEY, fetchImpl }),
});

test("paid web hire whose model answer stops at MAX_TOKENS ends refund_pending without split, paidCalls, or burned units", async () => {
  const resident = await seedTestResident({ slugSuffix: "cutoff-hire", hirePriceCents: 100 });
  const initialBudget = resident.budgetUnits;

  const startHire = await app.fetch(
    new Request(`https://shelter.test/api/mpp/checkout/${resident.slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "Write a detailed architecture review." }),
    }),
  );
  assert.equal(startHire.status, 201);
  const hireCreated = (await startHire.json()) as {
    checkoutId: string;
    checkoutSessionId: string;
    amountCents: number;
  };
  const hireSess = fakeSessions.get(hireCreated.checkoutSessionId)!;
  hireSess.status = "complete";
  hireSess.payment_status = "paid";

  const settled = await payments.settleAndDeliverWebHire({
    hireCheckoutId: hireCreated.checkoutId,
    auth: { internalWebhook: true },
    runtime: offlineServerModel(geminiReplying("MAX_TOKENS", "Half-finished paid answer...")),
  });
  assert.equal(settled.ok, true);
  if (!settled.ok) throw new Error(settled.detail);
  assert.equal(settled.status, "refund_pending");
  assert.equal(settled.answer, null);

  const [hireRow, ledgerCount, updatedResident, usage, cutOff] = await Promise.all([
    db.webHireCheckout.findUniqueOrThrow({ where: { id: hireCreated.checkoutId } }),
    db.ledgerEntry.count({ where: { residentId: resident.id } }),
    db.resident.findUniqueOrThrow({ where: { id: resident.id } }),
    db.dailyUsage.findMany({ where: { residentId: resident.id } }),
    db.auditEvent.findMany({ where: { residentId: resident.id, action: "answer-cut-off" } }),
  ]);
  assert.equal(hireRow.status, "refund_pending");
  assert.ok(hireRow.statusNote?.startsWith("The answer ran too long to finish, so it was not delivered. Try a shorter or narrower question."), hireRow.statusNote ?? "");
  assert.ok(!hireRow.statusNote?.includes("finishReason"), "the buyer's note carries no internal reason code");
  assert.equal(ledgerCount, 0, "no ledger split recorded for a cut-off paid hire");
  assert.equal(updatedResident.paidCalls, 0, "paidCalls is not incremented");
  assert.equal(updatedResident.budgetUnits, initialBudget, "reserved compute units are refunded");
  assert.equal(usage.reduce((n, u) => n + u.refunds, 0), 1, "one failed paid hire counts as one refund, not two");
  assert.equal(cutOff.length, 1, "the owner's audit log says why the answer was not delivered");
  assert.match(cutOff[0]!.detail ?? "", /finishReason=MAX_TOKENS/);
});

test("a paid web hire refused before the model runs still counts exactly one refund", async () => {
  const resident = await seedTestResident({ slugSuffix: "early-refusal", hirePriceCents: 100 });
  const startHire = await app.fetch(
    new Request(`https://shelter.test/api/mpp/checkout/${resident.slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "Review this layout." }),
    }),
  );
  assert.equal(startHire.status, 201);
  const hireCreated = (await startHire.json()) as { checkoutId: string; checkoutSessionId: string };
  const hireSess = fakeSessions.get(hireCreated.checkoutSessionId)!;
  hireSess.status = "complete";
  hireSess.payment_status = "paid";
  // Paid, then the resident stops taking calls: runTurn refuses before reserving a unit or calling the model.
  await db.resident.update({ where: { id: resident.id }, data: { status: "screened" } });

  const settled = await payments.settleAndDeliverWebHire({
    hireCheckoutId: hireCreated.checkoutId,
    auth: { internalWebhook: true },
    runtime: offlineServerModel(geminiReplying("STOP", "Should never be asked.")),
  });
  assert.equal(settled.ok, true);
  if (!settled.ok) throw new Error(settled.detail);
  assert.ok(["refunded", "refund_pending"].includes(settled.status), settled.status);
  const usage = await db.dailyUsage.findMany({ where: { residentId: resident.id } });
  assert.equal(usage.reduce((n, u) => n + u.refunds, 0), 1, "the payment path counts the refund the runtime didn't");
  assert.equal(await db.auditEvent.count({ where: { residentId: resident.id, action: "answer-cut-off" } }), 0);
});

test("free (non-hire) turn still returns a MAX_TOKENS answer as today", async () => {
  const resident = await seedTestResident({ slugSuffix: "cutoff-free", hirePriceCents: 100 });
  const turn = await runTurn(
    { residentId: resident.id, question: "Give a quick summary.", source: "mcp" },
    offlineServerModel(geminiReplying("MAX_TOKENS", "Half-finished free answer...")),
  );
  assert.equal(turn.ok, true);
  if (!turn.ok) throw new Error(turn.detail);
  assert.equal(turn.answer, "Half-finished free answer...");
  assert.equal(await db.auditEvent.count({ where: { residentId: resident.id, action: "answer-cut-off" } }), 0);
});
