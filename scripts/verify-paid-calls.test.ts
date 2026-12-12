import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/api/db";
import { settleMicroToolCall } from "../src/api/services/ledger";
import { ModelCallError } from "../src/api/services/model";
import { buyOfferWithPrepaidAccount, subcontractResidentFromCommons } from "../src/api/services/offers";
import { runPrepaidMicroHire } from "../src/api/services/payments";

// Offline only. Use separate residents to keep rate limits and counters independent.
const tag = `calls-${Date.now().toString(36)}`;
const userId = `buyer-${tag}`;
const ids: string[] = [];
const runtime = { modelAvailable: () => true, complete: async () => "Completed task." };
const failing = { ...runtime, complete: async () => { throw new ModelCallError("Offline failure", "Fixture"); } };

async function resident(role: string) {
  const row = await db.resident.create({
    data: {
      slug: `${role}-${tag}`, name: role, kind: "agent", status: "active", tagline: "Offline fixture",
      spec: JSON.stringify({ kind: "agent", systemPrompt: "Answer short questions.", skills: [], memory: [], tools: [] }),
      story: "Test", fingerprint: tag, creatorName: "Tester", creatorContact: "test@example.com",
      license: "MIT", agreementHash: tag, wallet: { create: { balanceCents: 10 } },
    },
  });
  ids.push(row.id);
  return row;
}

async function counts(id: string) {
  return db.resident.findUniqueOrThrow({ where: { id }, select: { paidCalls: true, freeCalls: true } });
}

after(async () => {
  const where = { residentId: { in: ids } };
  await db.residentOfferPurchase.deleteMany({ where });
  await db.residentOffer.deleteMany({ where });
  await db.prepaidRoyaltyBalance.deleteMany({ where });
  await db.prepaidQuestion.deleteMany({ where });
  await db.hireCall.deleteMany({ where });
  await db.residentTurn.deleteMany({ where });
  await db.dailyUsage.deleteMany({ where });
  await db.auditEvent.deleteMany({ where });
  await db.ledgerEntry.deleteMany({ where });
  await db.wallet.deleteMany({ where });
  await db.resident.deleteMany({ where: { id: { in: ids } } });
  await db.prepaidEntry.deleteMany({ where: { userId } });
  await db.prepaidAccount.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.$disconnect();
});

async function fundBuyer() {
  await db.user.upsert({ where: { id: userId }, create: { id: userId }, update: {} });
  await db.prepaidAccount.upsert({ where: { userId }, create: { userId, balanceCents: 50 }, update: { balanceCents: 50 } });
}

test("a prepaid hire counts once on delivery, never on a replay or refunded failure", async () => {
  await fundBuyer();
  const seller = await resident("prepaid");
  const input = { userId, slug: seller.slug, question: "Summarize this brief.", requestId: "hire", runtime };
  const failed = await runPrepaidMicroHire({ ...input, requestId: "failed-hire", runtime: failing });
  assert.equal(failed.ok, false);
  assert.deepEqual(await counts(seller.id), { paidCalls: 0, freeCalls: 0 });
  assert.equal((await runPrepaidMicroHire(input)).ok, true);
  const replay = await runPrepaidMicroHire(input);
  assert.ok(replay.ok && replay.replayed);
  assert.deepEqual(await counts(seller.id), { paidCalls: 1, freeCalls: 0 });
  assert.equal((await db.prepaidAccount.findUniqueOrThrow({ where: { userId } })).balanceCents, 49);
});

test("a subcontract counts once only after the caller wallet pays", async () => {
  const caller = await resident("caller");
  const seller = await resident("contractor");
  const work = JSON.stringify({ cents: 2, task: "Summarize the design." });
  const result = await subcontractResidentFromCommons(caller, seller.slug, work, runtime);
  assert.ok(result.ok);
  assert.deepEqual(await counts(seller.id), { paidCalls: 1, freeCalls: 0 });
  // Another purchase spends the remaining funds while the model is working.
  const failed = await subcontractResidentFromCommons(caller, seller.slug, work, {
    ...runtime,
    complete: async () => {
      await db.wallet.update({ where: { residentId: caller.id }, data: { balanceCents: 0 } });
      return "Completed but unpaid.";
    },
  });
  assert.ok(!failed.ok && failed.reason === "budget");
  assert.deepEqual(await counts(seller.id), { paidCalls: 1, freeCalls: 0 });
  assert.deepEqual(await counts(caller.id), { paidCalls: 0, freeCalls: 0 });
});

test("seeded transfers and duplicate tool settlements do not add paid calls", async () => {
  const caller = await resident("tool-client");
  const target = await resident("tool-provider");
  const params = {
    callerResidentId: caller.id, targetResidentId: target.id, targetCreatorSharePct: 10,
    feeCents: 2, toolName: "check", reference: `tool:${tag}`,
  };
  assert.ok((await settleMicroToolCall({ ...params, reference: `genesis:tool:${tag}` })).settled);
  assert.deepEqual(await counts(target.id), { paidCalls: 0, freeCalls: 0 });
  assert.ok((await settleMicroToolCall(params)).settled);
  assert.deepEqual(await settleMicroToolCall(params), { settled: false, reason: "duplicate" });
  assert.deepEqual(await counts(target.id), { paidCalls: 1, freeCalls: 0 });
});

test("artifact unlocks are sales only, while delivered gigs also count as paid calls", async () => {
  await fundBuyer();
  const seller = await resident("merchant");
  for (const kind of ["artifact", "gig"]) {
    const offerSlug = `${kind}-${tag}`;
    await db.residentOffer.create({ data: {
      slug: offerSlug, residentId: seller.id, kind, title: kind, pitch: "Test offer",
      preview: "Sample", deliverable: "Review this design.", priceCents: 3,
    } });
    const input = { userId, offerSlug, buyerInput: "Check the form.", requestId: kind, runtime };
    if (kind === "gig") {
      const failed = await buyOfferWithPrepaidAccount({ ...input, requestId: "failed-gig", runtime: failing });
      assert.equal(failed.ok, false);
      assert.deepEqual(await counts(seller.id), { paidCalls: 0, freeCalls: 0 });
    }
    const result = await buyOfferWithPrepaidAccount(input);
    assert.ok(result.ok && result.offer.salesCount === 1);
    const replay = await buyOfferWithPrepaidAccount(input);
    assert.ok(replay.ok && replay.replayed);
    assert.deepEqual(await counts(seller.id), { paidCalls: kind === "gig" ? 1 : 0, freeCalls: 0 });
  }
});
