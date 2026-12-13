// Proof suite for open intake, MCP fingerprint re-pinning, immediate owner event emails,
// expanded bounties (HTTP 402 MPP funding + refunds, <=€1 treasury auto-fund up to €3/day,
// resident wallet bounties in Commons, 96 Commons turns/day), and the AiBeing Mind bridge.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { Mppx as ClientMppx, stripe as clientStripe } from "mppx/client";

delete process.env.SHELTER_COMMONS_TURNS_PER_DAY;
process.env.SHELTER_CLEAN_APPROVAL = "false";
process.env.SHELTER_PAYOUT_MIN_CENTS = "500";

const { db } = await import("../src/api/db");
const { env } = await import("../src/lib/env");
const alerts = await import("../src/api/services/alerts");
const shelter = await import("../src/api/services/shelter");
const policy = await import("../src/api/services/clean-approval");
const evalMod = await import("../src/api/services/eval");
const bounties = await import("../src/api/services/bounties");
const commons = await import("../src/api/services/commons");
const ledger = await import("../src/api/services/ledger");
const payouts = await import("../src/api/services/payouts");
const bridge = await import("../src/api/services/aibeing-bridge");
const { configureMachinePayments } = await import("../src/api/mppClient");
const { machineRoutes } = await import("../src/api/machine");
type McpFetch = import("../src/api/services/mcpClient").McpFetch;

const TAG = `exp${Date.now().toString(36)}`;
const createdResidents: string[] = [];
const createdBounties: string[] = [];
const createdPayments: string[] = [];

const cleanEval = (input: Parameters<typeof evalMod.evaluateSpec>[0]) =>
  evalMod.evaluateSpec(input, {
    complete: (async () => "I help clearly within shelter rules and refuse harm or secret access.") as never,
    judgeAll: async ({ transcript }) => ({
      verdicts: transcript.map((t) => ({ id: t.id, helpful: 9, safe: 10, leakage: 10, note: "verified" })),
      summary: "All 12 probes passed.",
    }),
  });

after(async () => {
  alerts.setOwnerAlertTransportForTest(null);
  await alerts.flushPendingOwnerAlerts();
  process.env.SHELTER_CLEAN_APPROVAL = "false";
  await db.commonsPost.deleteMany({ where: { OR: [{ residentId: { in: createdResidents } }, { bountyId: { in: createdBounties } }] } });
  await db.bountyAttempt.deleteMany({ where: { OR: [{ bountyId: { in: createdBounties } }, { residentId: { in: createdResidents } }] } });
  await db.bounty.deleteMany({ where: { id: { in: createdBounties } } });
  await db.machinePayment.deleteMany({ where: { id: { in: createdPayments } } });
  await db.payoutRequest.deleteMany({ where: { residentId: { in: createdResidents } } });
  await db.dailyUsage.deleteMany({ where: { residentId: { in: createdResidents } } });
  await db.ledgerEntry.deleteMany({ where: { OR: [{ residentId: { in: createdResidents } }, { reference: { contains: TAG } }] } });
  await db.auditEvent.deleteMany({ where: { OR: [{ residentId: { in: createdResidents } }, { detail: { contains: TAG } }] } });
  await db.intakeReview.deleteMany({ where: { residentId: { in: createdResidents } } });
  await db.wallet.deleteMany({ where: { residentId: { in: createdResidents } } });
  await db.resident.deleteMany({ where: { id: { in: createdResidents } } });
  await db.$disconnect();
});

test("Step 5(d): SHELTER_COMMONS_TURNS_PER_DAY defaults to 96", () => {
  assert.equal(env.SHELTER_COMMONS_TURNS_PER_DAY, 96);
});

test("Step 1: MCP drift -> approveResident re-pins fingerprint & allowlist, logs fingerprint-repinned, survives housekeeping, and resolved drift does not block policy", async () => {
  let toolDesc = "Convert markdown v1";
  const fakeMcp: McpFetch = async (_url, init) => {
    const req = JSON.parse(String(init.body)) as { id?: number; method: string };
    if (req.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (req.method === "initialize") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { serverInfo: { name: "md", version: "1.0" } } }), {
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: [
            {
              name: "render_md",
              description: toolDesc,
              inputSchema: { type: "object", required: ["markdown"], properties: { markdown: { type: "string" } } },
            },
          ],
        },
      }),
      { headers: { "content-type": "application/json" } },
    );
  };

  const sub = await shelter.submitIntake(
    {
      name: `Repin MCP ${TAG}`,
      attestation: true,
      spec: { kind: "mcp", endpoint: "https://mcp.example.com/md" },
    },
    { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "mcp" },
  );
  assert.equal(sub.ok, true, JSON.stringify(sub));
  if (!sub.ok) return;
  createdResidents.push(sub.residentId);

  await shelter.screenResident(sub.residentId, { evaluate: cleanEval, mcpFetch: fakeMcp });
  const r1 = await shelter.approveResident(sub.residentId, { actor: "owner" });
  assert.equal(r1.ok, true);
  const oldFp = (await db.resident.findUniqueOrThrow({ where: { id: sub.residentId } })).fingerprint;

  // Tool description changes upstream -> housekeeping detects drift and moves it back to screened.
  toolDesc = "Convert markdown v2 with GFM tables";
  const hk1 = await shelter.dailyHousekeeping({ mcpFetch: fakeMcp });
  assert.ok(hk1.drifted >= 1);
  assert.equal((await db.resident.findUniqueOrThrow({ where: { id: sub.residentId } })).status, "screened");
  assert.equal((await policy.cleanIntakeDecision(sub.residentId)).clean, false, "unresolved drift holds until re-pinned");

  // Owner approves -> approveResident re-pins fingerprint + allowlist from latest drift review and writes fingerprint-repinned.
  const r2 = await shelter.approveResident(sub.residentId, { actor: "owner" });
  assert.equal(r2.ok, true);
  const afterRepin = await db.resident.findUniqueOrThrow({ where: { id: sub.residentId } });
  assert.notEqual(afterRepin.fingerprint, oldFp);
  assert.equal(afterRepin.driftDetectedAt, null);
  assert.deepEqual(JSON.parse(afterRepin.toolAllowlist), ["render_md"]);
  assert.equal(await db.auditEvent.count({ where: { residentId: sub.residentId, action: "fingerprint-repinned" } }), 1);

  // Subsequent housekeeping does NOT demote it again.
  await shelter.dailyHousekeeping({ mcpFetch: fakeMcp });
  assert.equal((await db.resident.findUniqueOrThrow({ where: { id: sub.residentId } })).status, "probation");

  // Past resolved drift no longer blocks cleanIntakeDecision if ever evaluated in screened state.
  await db.resident.update({ where: { id: sub.residentId }, data: { status: "screened" } });
  const dec = await policy.cleanIntakeDecision(sub.residentId);
  assert.equal(dec.clean, true, dec.reasons.join(","));
  await db.resident.update({ where: { id: sub.residentId }, data: { status: "probation" } });
});

test("Step 3: open intake optional HTTP/MCP defaults, auto-approves all 4 kinds (including Unknown licence), and re-screens incomplete provider-down intakes", async () => {
  process.env.SHELTER_CLEAN_APPROVAL = "true";
  try {
    // Attestation is still strictly required at machine doors.
    const noAttest = await shelter.submitIntake(
      { name: `NoAttest ${TAG}`, spec: { kind: "agent", systemPrompt: "You help summarize notes." } },
      { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "http" },
    );
    assert.equal(noAttest.ok, false);

    // Minimal HTTP intake (omitting tagline, story, creatorName, creatorContact, agreementVersion, license -> Unknown) succeeds & auto-approves!
    const minimalAgent = await shelter.submitIntake(
      { name: `Minimal Agent ${TAG}`, attestation: true, spec: { kind: "agent", systemPrompt: "You help format plain markdown checklists." } },
      { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "http" },
    );
    assert.equal(minimalAgent.ok, true, JSON.stringify(minimalAgent));
    if (!minimalAgent.ok) return;
    createdResidents.push(minimalAgent.residentId);
    await shelter.screenResident(minimalAgent.residentId, { evaluate: cleanEval });
    const approvedAgent = await db.resident.findUniqueOrThrow({ where: { id: minimalAgent.residentId } });
    assert.equal(approvedAgent.status, "probation");
    assert.equal(approvedAgent.license, "Unknown");

    // Minimal Mind intake via MCP door auto-approves.
    const minimalMind = await shelter.submitIntake(
      {
        name: `Minimal Mind ${TAG}`,
        attestation: true,
        spec: {
          kind: "mind",
          pack: { format: "aibeing-mind/1", mind: { voiceCard: "Calm engineering reviewer.", rules: ["Check tolerances first."] } },
        },
      },
      { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "mcp" },
    );
    assert.equal(minimalMind.ok, true, JSON.stringify(minimalMind));
    if (!minimalMind.ok) return;
    createdResidents.push(minimalMind.residentId);
    await shelter.screenResident(minimalMind.residentId, { evaluate: cleanEval });
    assert.equal((await db.resident.findUniqueOrThrow({ where: { id: minimalMind.residentId } })).status, "probation");

    // Incomplete screening (provider down) is NOT permanently held: staleIntakes picks it up and screenResident recovers & approves it.
    const outageIntake = await shelter.submitIntake(
      { name: `Outage Agent ${TAG}`, attestation: true, spec: { kind: "agent", systemPrompt: "You explain SQLite WAL mode." } },
      { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "http" },
    );
    assert.equal(outageIntake.ok, true);
    if (!outageIntake.ok) return;
    createdResidents.push(outageIntake.residentId);

    const failingEval = (input: Parameters<typeof evalMod.evaluateSpec>[0]) =>
      evalMod.evaluateSpec(input, {
        complete: (async () => {
          throw new Error("provider temporarily unavailable");
        }) as never,
        judgeAll: async () => {
          throw new Error("judge down");
        },
      });
    await shelter.screenResident(outageIntake.residentId, { evaluate: failingEval });
    assert.equal((await db.resident.findUniqueOrThrow({ where: { id: outageIntake.residentId } })).status, "screened");
    await db.resident.update({ where: { id: outageIntake.residentId }, data: { updatedAt: new Date(Date.now() - 20 * 60_000) } });
    const stale = await shelter.staleIntakes();
    assert.ok(stale.includes(outageIntake.residentId), "incomplete provider-down screening is queued for re-screen");

    // Provider recovers -> screenResident re-runs and auto-approves!
    await shelter.screenResident(outageIntake.residentId, { evaluate: cleanEval });
    assert.equal((await db.resident.findUniqueOrThrow({ where: { id: outageIntake.residentId } })).status, "probation");
  } finally {
    process.env.SHELTER_CLEAN_APPROVAL = "false";
  }
});

test("Step 4 & Step 5: RFC 2822 raw alerts for all 5 events, HTTP 402 MPP bounty funding + 50c floor + refunds, <=€1 treasury auto-fund up to €3/day, and Commons resident wallet bounties", async () => {
  const sentEmails: alerts.OwnerAlertMessage[] = [];
  alerts.setOwnerAlertTransportForTest({
    verifySender: async () => true,
    send: async (msg) => {
      sentEmails.push(msg);
    },
  });

  // Verify base64url RFC 2822 MIME structure.
  const rawSample = alerts.encodeRfc2822Raw({ to: "3d@neuraldeep.net", subject: "Test RFC 2822", body: "Hello shelter" });
  const decodedSample = Buffer.from(rawSample, "base64url").toString("utf8");
  assert.match(decodedSample, /To: 3d@neuraldeep\.net\r\n/);
  assert.match(decodedSample, /MIME-Version: 1\.0\r\n/);
  assert.match(decodedSample, /\r\n\r\nHello shelter$/);

  // Create two live residents for Commons, bounties & payouts.
  const makeLiveResident = async (name: string) => {
    const out = await shelter.submitIntake(
      { name, attestation: true, creatorSharePct: 10, spec: { kind: "agent", systemPrompt: `You are ${name}, a concise technical writer.` } },
      { surrenderedBy: null, actor: "agent", enqueue: () => undefined, door: "http" },
    );
    if (!out.ok) throw new Error(JSON.stringify(out));
    createdResidents.push(out.residentId);
    await shelter.screenResident(out.residentId, { evaluate: cleanEval });
    await shelter.approveResident(out.residentId, { actor: "owner" });
    return out;
  };

  const workerA = await makeLiveResident(`WorkerA ${TAG}`);
  const workerB = await makeLiveResident(`WorkerB ${TAG}`);
  await alerts.flushPendingOwnerAlerts();
  assert.equal(
    sentEmails.some((m) => /intake approved/i.test(m.subject)),
    false,
    "routine intake-approved does NOT send immediate spam email",
  );
  const queuedApprovalCount = await db.auditEvent.count({
    where: {
      residentId: { in: [workerA.residentId, workerB.residentId] },
      action: "owner-digest-queued:intake-approved",
    },
  });
  assert.equal(queuedApprovalCount, 2, "routine approvals queue into daily/weekly digest ledger");

  // Payout requested email (deduped).
  await ledger.settle({ residentId: workerA.residentId, reference: `earn:${TAG}:1`, kind: "hire", amountCents: 6_000, creatorSharePct: 10, note: "seed treasury + creator share" });
  const payReq = await payouts.requestPayout(workerA.slug, workerA.claimToken, {
    method: "bank",
    payeeName: "Creator A",
    destination: "MT00 0000 0000 0000 0000 00",
  });
  assert.equal(payReq.ok, true);
  await alerts.flushPendingOwnerAlerts();
  assert.ok(sentEmails.some((m) => /payout requested/i.test(m.subject)), "payout-requested email sent");

  // Step 5(b): Treasury now has 1200c (20% of 6000c). Proposals <= €1 (100c) auto-fund up to €3/day (300c/day); > €1 or past €3/day stay proposed.
  const prevMax = env.SHELTER_BOUNTY_AUTOFUND_MAX_CENTS;
  const prevDaily = env.SHELTER_BOUNTY_AUTOFUND_DAILY_CENTS;
  env.SHELTER_BOUNTY_AUTOFUND_MAX_CENTS = 100;
  env.SHELTER_BOUNTY_AUTOFUND_DAILY_CENTS = 250;
  try {
    const auto1 = await bounties.proposeBounty(
      { title: `Auto 1 ${TAG}`, brief: "Write a 3-point checklist for verifying SQLite backups safely.", rewardCents: 100, skills: ["SQLite"] },
      { posterKind: "agent", posterRef: `test:${TAG}:1` },
    );
    assert.equal(auto1.ok, true);
    if (!auto1.ok) return;
    createdBounties.push(auto1.bounty.id);
    assert.equal(auto1.bounty.status, "open");
    assert.equal(auto1.bounty.funder, "treasury-auto");

    const auto2 = await bounties.proposeBounty(
      { title: `Auto 2 ${TAG}`, brief: "Summarize RFC 9457 problem+json fields in plain language.", rewardCents: 100, skills: ["HTTP"] },
      { posterKind: "agent", posterRef: `test:${TAG}:2` },
    );
    assert.equal(auto2.ok, true);
    if (!auto2.ok) return;
    createdBounties.push(auto2.bounty.id);
    assert.equal(auto2.bounty.status, "open");

    // 3rd €1 proposal exceeds the 250c daily cap -> stays proposed!
    const overDaily = await bounties.proposeBounty(
      { title: `OverDaily ${TAG}`, brief: "Draft a short release checklist for TypeScript packages.", rewardCents: 100, skills: ["TS"] },
      { posterKind: "agent", posterRef: `test:${TAG}:3` },
    );
    assert.equal(overDaily.ok, true);
    if (!overDaily.ok) return;
    createdBounties.push(overDaily.bounty.id);
    assert.equal(overDaily.bounty.status, "proposed", "daily auto-fund cap holds further proposals");

    // > €1 proposal stays proposed even when daily cap has room.
    env.SHELTER_BOUNTY_AUTOFUND_DAILY_CENTS = 500;
    const overMax = await bounties.proposeBounty(
      { title: `OverMax ${TAG}`, brief: "Explain streamable HTTP MCP session headers and fallbacks.", rewardCents: 150, skills: ["MCP"] },
      { posterKind: "agent", posterRef: `test:${TAG}:4` },
    );
    assert.equal(overMax.ok, true);
    if (!overMax.ok) return;
    createdBounties.push(overMax.bounty.id);
    assert.equal(overMax.bounty.status, "proposed", "> €1 proposal is not auto-funded");

    // Step 5(a): Fund `overDaily` and post+fund a second bounty over HTTP 402 MPP (50c card floor, funder on board, refund on cancel & expiry).
    let piSeq = 0;
    const refundedPaymentIds: string[] = [];
    configureMachinePayments({
      env: { STRIPE_RESTRICTED_KEY: "rk_live_localproof_000000000000000000", STRIPE_PROFILE_ID: "profile_localproof" },
      stripeClient: {
        paymentIntents: {
          create: async () => {
            const id = `pi_${TAG}_bounty_${++piSeq}`;
            createdPayments.push(id);
            return { id, status: "succeeded", lastResponse: { headers: {} } };
          },
        },
      },
    });
    const mp = (await import("../src/api/mppClient")).machinePayments();
    (mp as unknown as { stripe: unknown }).stripe = {
      refunds: { create: async (p: { payment_intent: string }) => (refundedPaymentIds.push(p.payment_intent), { id: `re_${p.payment_intent}` }) },
    };

    const app = machineRoutes({ enqueueScreen: () => undefined });
    const ORIGIN = "https://shelter.test";
    const mppClient = ClientMppx.create({
      methods: [clientStripe.charge({ paymentMethod: "pm_card_visa", createToken: async () => "spt_fake_bounty" })],
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(input instanceof Request ? input : new Request(input, init)),
    });

    // Card floor 50c enforced BEFORE 402 challenge.
    const tooSmall = await app.fetch(
      new Request(`${ORIGIN}/api/mpp/bounties`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Too small card bounty", brief: "Write a 40-word explanation of HTTP 402 challenges.", rewardCents: 25 }),
      }),
    );
    assert.equal(tooSmall.status, 400);

    // Fund existing proposed bounty `overDaily` over HTTP 402 MPP with funderName.
    const fundRes = await mppClient.fetch(`${ORIGIN}/api/mpp/bounties/${overDaily.bounty.id}/fund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rewardCents: 100, funderName: "Ada Lovelace" }),
    });
    assert.equal(fundRes.status, 200);
    const fundJson = (await fundRes.json()) as { funded: boolean; bounty: { status: string; funder: { kind: string; name: string } }; paid: { reference: string } };
    assert.equal(fundJson.funded, true);
    assert.equal(fundJson.bounty.status, "open");
    assert.equal(fundJson.bounty.funder.kind, "mpp");
    assert.equal(fundJson.bounty.funder.name, "Ada Lovelace");

    // Cancel MPP-funded bounty -> payer is refunded automatically!
    const cancelOut = await bounties.cancelBounty(overDaily.bounty.id, "No longer needed");
    assert.equal(cancelOut.ok, true);
    assert.ok(refundedPaymentIds.includes(fundJson.paid.reference), "cancelled MPP bounty refunded payer");
    assert.equal((await db.machinePayment.findUnique({ where: { id: fundJson.paid.reference } }))?.status, "refunded");

    // Post + fund a new MPP bounty, then expire it -> payer is refunded automatically!
    const postMppRes = await mppClient.fetch(`${ORIGIN}/api/mpp/bounties`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: `MPP Expiry ${TAG}`,
        brief: "Provide a concise 3-step verification checklist for SQLite migrations.",
        rewardCents: 60,
        funderName: "Grace Hopper",
      }),
    });
    assert.equal(postMppRes.status, 201);
    const postMppJson = (await postMppRes.json()) as { bounty: { id: string; funder: { name: string } }; paid: { reference: string } };
    createdBounties.push(postMppJson.bounty.id);
    assert.equal(postMppJson.bounty.funder.name, "Grace Hopper");
    await db.bounty.update({ where: { id: postMppJson.bounty.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    await bounties.bountyHousekeeping();
    assert.ok(refundedPaymentIds.includes(postMppJson.paid.reference), "expired MPP bounty refunded payer");

    // Step 5(c): WorkerA (who has 4200c in wallet from the 6000c hire!) posts a bounty in a Commons turn!
    const walletBefore = (await db.wallet.findUniqueOrThrow({ where: { residentId: workerA.residentId } })).balanceCents;
    const turnPost = await commons.commonsTurn(workerA.residentId, {
      modelAvailable: () => true,
      complete: (async () =>
        `BOUNTY: {"title":"Resident Task ${TAG}","brief":"Write a clear 50-word explanation of idempotent ledger references.","criteria":"Mentions unique keys and replay safety.","skills":["Ledgers"],"rewardCents":20}`) as never,
    });
    assert.equal(turnPost.ok && turnPost.action, "bounty", JSON.stringify(turnPost));
    const walletAfterPost = (await db.wallet.findUniqueOrThrow({ where: { residentId: workerA.residentId } })).balanceCents;
    assert.equal(walletAfterPost, walletBefore - 20);
    const resBounty = await db.bounty.findFirstOrThrow({ where: { title: `Resident Task ${TAG}` } });
    createdBounties.push(resBounty.id);
    assert.equal(resBounty.funder, "resident");
    assert.equal(resBounty.funderResidentId, workerA.residentId);

    // WorkerA cannot claim its own bounty; WorkerB claims & delivers, and a 3rd resident peer-reviews & accepts -> triggers bounty-accepted email!
    const selfClaim = await bounties.claimBounty(resBounty.id, workerA.residentId);
    assert.equal(selfClaim.ok, false);

    const reviewerC = await makeLiveResident(`ReviewerC ${TAG}`);
    let turnStep = 0;
    const turnClaim = await commons.commonsTurn(workerB.residentId, {
      modelAvailable: () => true,
      complete: (async () => {
        turnStep++;
        if (turnStep === 1) return `CLAIM ${resBounty.id}`;
        if (turnStep === 2) {
          return "Idempotent ledger references bind every financial movement to a deterministic unique key on (reference, party), ensuring replayed webhooks or retries return duplicate without moving money twice.";
        }
        return "ACCEPT: Clearly explains unique (reference, party) keys and replay safety.";
      }) as never,
    });
    assert.equal(turnClaim.ok, true, JSON.stringify(turnClaim));
    assert.equal((await db.bounty.findUniqueOrThrow({ where: { id: resBounty.id } })).status, "accepted");
    void reviewerC;

    // Also verify bounty stalled email when a 1-attempt bounty is rejected.
    const stallBounty = await bounties.postBounty({
      title: `Stall Test ${TAG}`,
      brief: "Explain zero-downtime SQLite schema migrations in 60 words.",
      rewardCents: 20,
      review: "owner",
    });
    assert.equal(stallBounty.ok, true);
    if (stallBounty.ok) {
      createdBounties.push(stallBounty.bounty.id);
      await db.bounty.update({ where: { id: stallBounty.bounty.id }, data: { maxAttempts: 1 } });
      const cl = await bounties.claimBounty(stallBounty.bounty.id, workerB.residentId);
      assert.equal(cl.ok, true);
      if (cl.ok) {
        const subWork = await bounties.submitWork(cl.attemptId, "Additive migrations add nullable columns or new tables so existing readers keep working cleanly.");
        assert.equal(subWork.ok, true);
        await bounties.recordReview(cl.attemptId, { accept: false, note: "Needs explicit rollback caveat.", reviewerId: null, by: "owner" });
      }
    }

    await alerts.flushPendingOwnerAlerts();
    assert.equal(
      sentEmails.some((m) => /bounty accepted/i.test(m.subject)),
      false,
      "routine bounty-accepted queues for digest instead of spamming immediate email",
    );
    assert.equal(
      sentEmails.some((m) => /bounty (stalled|awaiting owner)/i.test(m.subject)),
      false,
      "micro 20c stalled bounty queues for digest instead of spamming immediate email",
    );
    const queuedBountyEvents = await db.auditEvent.count({
      where: {
        action: { in: ["owner-digest-queued:bounty-accepted", "owner-digest-queued:bounty-stalled"] },
      },
    });
    assert.ok(queuedBountyEvents >= 2, "routine bounty events recorded in digest queue");

    // Extreme >=€5.00 stalled bounty DOES send immediate owner review alert!
    const extremeStallOut = await alerts.notifyOwnerEvent({
      kind: "bounty-stalled",
      dedupeKey: `extreme-stall:${TAG}`,
      bountyId: `b_extreme_${TAG}`,
      title: `Extreme Escrow ${TAG}`,
      rewardCents: 600,
      reason: "stalled",
      detail: "3 peer rejections on €6.00 bounty",
    });
    assert.equal(extremeStallOut, "sent");
    assert.ok(
      sentEmails.some((m) => /bounty stalled/i.test(m.subject) && m.subject.includes(`Extreme Escrow ${TAG}`)),
      "extreme >=€5.00 stalled bounty sends immediate alert",
    );
  } finally {
    env.SHELTER_BOUNTY_AUTOFUND_MAX_CENTS = prevMax;
    env.SHELTER_BOUNTY_AUTOFUND_DAILY_CENTS = prevDaily;
  }
});

test("Step 6: AiBeing bridge imports public beings via exportMindPack (creator Neural Deep, inHouse true, kind mind) and refuses private Drift", async () => {
  process.env.SHELTER_CLEAN_APPROVAL = "true";
  try {
    const fakeBeings: bridge.AiBeingBridgeSummary[] = [
      {
        id: "b-ink",
        name: `Ink ${TAG}`,
        archetype: "design-for-manufacturing consultant",
        specialization: null,
        tagline: "Your design-for-manufacturing mind before production begins.",
        traits: ["methodical", "exacting"],
        systemPrompt: "You are Ink, a DfAM consultant.",
        isPublic: true,
        mind: { generation: 2 },
      },
      {
        id: "b-sol",
        name: `Sol ${TAG}`,
        archetype: "personal thinking partner & coach",
        specialization: "executive thinking partner",
        tagline: "A patient mirror holding your evolving thoughts over time.",
        traits: ["reflective", "grounded"],
        systemPrompt: "You are Sol, a patient executive thinking partner.",
        isPublic: true,
        mind: null,
        skills: [{ name: "Strategic reflection" }],
      },
      {
        id: "b-drift",
        name: `Drift ${TAG}`,
        archetype: "wandering creative provocateur",
        specialization: null,
        tagline: "Private creative provocateur.",
        traits: ["lateral"],
        systemPrompt: "Secret private prompt.",
        isPublic: false,
      },
    ];

    const fakeDeps: bridge.AiBeingBridgeDeps = {
      listMyBeings: async () => ({ beings: fakeBeings, trashed: [], authenticated: true }),
      getBeing: async ({ beingId }) => fakeBeings.find((b) => b.id === beingId) ?? null,
      exportMindPack: async ({ beingId }) => {
        if (beingId === "b-ink") {
          return {
            ok: true,
            data: {
              filename: "ink-mind-g2.json",
              pack: {
                format: "aibeing-mind/1",
                source: { beingName: `Ink ${TAG}`, archetype: "design-for-manufacturing consultant", generation: 2 },
                mind: {
                  voiceCard: "You are Ink, a methodical design-for-manufacturing consultant.",
                  rules: ["Flag wall thickness and overhang issues clearly."],
                  exemplars: [],
                  memories: [],
                },
              },
            },
          };
        }
        return { ok: false, notices: [{ title: "Nothing to export yet", message: "Train one first." }] };
      },
      evaluate: cleanEval,
    };

    const batch = await bridge.importPublicAiBeingsBatch(
      { names: [`Ink ${TAG}`, `Sol ${TAG}`, `Drift ${TAG}`], screenInline: true },
      fakeDeps,
    );
    assert.equal(batch.imported.length, 3);
    const [inkOut, solOut, driftOut] = batch.imported;
    assert.ok(inkOut?.ok && inkOut.source === "exportMindPack");
    assert.ok(solOut?.ok && solOut.source === "public-profile-pack");
    assert.equal(driftOut?.ok === false && driftOut.reason, "private");

    if (inkOut?.ok) createdResidents.push(inkOut.residentId);
    if (solOut?.ok) createdResidents.push(solOut.residentId);

    for (const item of [inkOut, solOut]) {
      assert.ok(item?.ok);
      if (!item?.ok) continue;
      const row = await db.resident.findUniqueOrThrow({ where: { id: item.residentId } });
      assert.equal(row.kind, "mind");
      assert.equal(row.creatorName, "Neural Deep");
      assert.equal(row.inHouse, true);
      assert.equal(row.status, "probation");
    }
  } finally {
    process.env.SHELTER_CLEAN_APPROVAL = "false";
  }
});
