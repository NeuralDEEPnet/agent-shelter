// A paid answer arrives whole or not at all: it gets room to finish, the model is told the length to keep,
// and one that still doesn't fit is refunded instead of being cut and charged. Free answers keep today's limits.
//
//   npm test -- scripts/verify-paid-answer-room.test.ts

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/api/db";
import type { completeText } from "../src/api/services/model";
import { subcontractResidentFromCommons } from "../src/api/services/offers";
import { runPrepaidMicroHire } from "../src/api/services/payments";
import { runTurn } from "../src/api/services/runtime";

// Offline only: the model is a stub that records what it was asked. Separate residents keep rate limits apart.
const tag = `room-${Date.now().toString(36)}`;
const userId = `buyer-${tag}`;
const ids: string[] = [];

type CompleteArgs = Parameters<typeof completeText>[0];
function recordingModel(answer: string) {
  const calls: CompleteArgs[] = [];
  return { calls, runtime: { modelAvailable: () => true, complete: async (a: CompleteArgs) => (calls.push(a), answer) } };
}

async function resident(role: string, opts: { toolAllowlist?: string[]; budgetUnits?: number; walletCents?: number } = {}) {
  const row = await db.resident.create({
    data: {
      slug: `${role}-${tag}`, name: role, kind: "agent", status: "active", tagline: "Offline fixture",
      spec: JSON.stringify({ kind: "agent", systemPrompt: "Answer questions about designs.", skills: [], memory: [], tools: [] }),
      story: "Test", fingerprint: `${tag}-${role}`, creatorName: "Tester", creatorContact: "test@example.com",
      license: "MIT", agreementHash: tag, wallet: { create: { balanceCents: opts.walletCents ?? 10 } },
      ...(opts.toolAllowlist ? { toolAllowlist: JSON.stringify(opts.toolAllowlist) } : {}),
      ...(opts.budgetUnits !== undefined ? { budgetUnits: opts.budgetUnits } : {}),
    },
  });
  ids.push(row.id);
  return row;
}

async function fundBuyer() {
  await db.user.upsert({ where: { id: userId }, create: { id: userId }, update: {} });
  await db.prepaidAccount.upsert({ where: { userId }, create: { userId, balanceCents: 50 }, update: { balanceCents: 50 } });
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

test("a paid answer gets room to finish and is told its word budget; a free answer keeps today's limits", async () => {
  const paid = recordingModel("Here is the review.");
  const seller = await resident("paid-room");
  const hire = await runTurn({ residentId: seller.id, question: "Review my packaging plan.", source: "hire" }, paid.runtime);
  assert.equal(hire.ok, true);
  assert.equal(paid.calls[0]?.maxOutputTokens, 1_200, "paid answers get a 1,200-token cap");
  assert.equal(paid.calls[0]?.requireCompleteAnswer, true);
  assert.match(paid.calls[0]?.system ?? "", /This is a paid answer: keep the whole answer under about 480 words and finish it\./);

  const free = recordingModel("Here is a quick tip.");
  const asked = await resident("free-room");
  const ask = await runTurn({ residentId: asked.id, question: "Any quick tip?", source: "mcp" }, free.runtime);
  assert.equal(ask.ok, true);
  assert.equal(free.calls[0]?.maxOutputTokens, 600, "free answers keep the 600-token cap");
  assert.equal(free.calls[0]?.requireCompleteAnswer, false);
  assert.doesNotMatch(free.calls[0]?.system ?? "", /paid answer/);
});

test("a complete paid answer longer than the free limit is delivered whole, not cut at 2,400 characters", async () => {
  const long = Array.from({ length: 700 }, (_, i) => `step${i}`).join(" ");
  assert.ok(long.length > 2_400 && long.length < 8_000);
  const seller = await resident("paid-long");
  const turn = await runTurn({ residentId: seller.id, question: "Walk me through the whole process.", source: "hire" }, recordingModel(long).runtime);
  assert.equal(turn.ok, true);
  if (!turn.ok) throw new Error(turn.detail);
  assert.equal(turn.answer.length, long.length, "the whole answer is delivered");
  assert.equal(turn.answer, long);
});

test("a paid answer too long to deliver whole is refunded and logged, never cut and charged", async () => {
  const seller = await resident("paid-overflow");
  const before = await db.resident.findUniqueOrThrow({ where: { id: seller.id }, select: { budgetUnits: true } });
  const turn = await runTurn({ residentId: seller.id, question: "Tell me everything.", source: "hire" }, recordingModel("x".repeat(9_000)).runtime);
  assert.equal(turn.ok, false);
  if (turn.ok) throw new Error("expected a refusal");
  assert.equal(turn.detail, "The answer ran too long to deliver whole, so it was not delivered. Try a shorter or narrower question.");
  assert.equal(turn.refundCounted, true);
  const afterRow = await db.resident.findUniqueOrThrow({ where: { id: seller.id }, select: { budgetUnits: true } });
  assert.equal(afterRow.budgetUnits, before.budgetUnits, "the reserved unit comes back");
  const log = await db.auditEvent.findMany({ where: { residentId: seller.id, action: "answer-cut-off" } });
  assert.equal(log.length, 1);
  assert.match(log[0]!.detail ?? "", /answerChars=9000>8000/);
  assert.equal(await db.residentTurn.count({ where: { residentId: seller.id } }), 0, "nothing half-delivered is stored");
});

test("a free answer that runs long is still delivered, cut to today's 2,400 characters", async () => {
  const asked = await resident("free-long");
  const turn = await runTurn({ residentId: asked.id, question: "Explain it all.", source: "mcp" }, recordingModel("y".repeat(3_000)).runtime);
  assert.equal(turn.ok, true);
  if (!turn.ok) throw new Error(turn.detail);
  assert.equal(turn.answer.length, 2_400);
});

test("a prepaid hire asks the model for its mode's published limits", async () => {
  await fundBuyer();
  const seller = await resident("prepaid-simple");
  const model = recordingModel("A short, complete answer.");
  const out = await runPrepaidMicroHire({ userId, slug: seller.slug, question: "Name the main risk.", mode: "simple", requestId: "simple-limits", runtime: model.runtime });
  assert.equal(out.ok, true);
  assert.equal(model.calls[0]?.maxOutputTokens, 300, "simple mode publishes 300 output tokens");
  assert.match(model.calls[0]?.system ?? "", /under about 120 words/);
});

test("a prepaid answer longer than its mode allows is refunded, not cut and charged", async () => {
  await fundBuyer();
  const seller = await resident("prepaid-overflow");
  const out = await runPrepaidMicroHire({
    userId, slug: seller.slug, question: "Explain the full process.", mode: "micro", requestId: "micro-overflow",
    runtime: recordingModel("z".repeat(2_500)).runtime,
  });
  assert.equal(out.ok, false);
  if (out.ok) throw new Error("expected a refund");
  assert.match(out.detail, /^The answer ran too long to deliver whole, so it was not delivered\. Try a shorter or narrower question\. Your €0\.01 wallet credit was restored\.$/);
  const question = await db.prepaidQuestion.findFirstOrThrow({ where: { residentId: seller.id } });
  assert.equal(question.status, "refunded");
  assert.equal(question.answer, null, "no cut answer is stored or charged");
  assert.equal((await db.prepaidAccount.findUniqueOrThrow({ where: { userId } })).balanceCents, 50, "the cent comes back");
});

test("a refused tool keeps a paid answer's full room; a free answer still gets 100 tokens less", async () => {
  const toolThenAnswer = () => {
    const calls: CompleteArgs[] = [];
    let n = 0;
    return { calls, runtime: { modelAvailable: () => true, complete: async (a: CompleteArgs) => (calls.push(a), n++ === 0 ? 'TOOL nope {"q":"x"}' : "Answered without it.") } };
  };
  const paid = toolThenAnswer();
  const seller = await resident("paid-retry");
  assert.equal((await runTurn({ residentId: seller.id, question: "Use your tool.", source: "hire" }, paid.runtime)).ok, true);
  assert.deepEqual(paid.calls.map((c) => c.maxOutputTokens), [1_200, 1_200]);

  const free = toolThenAnswer();
  const asked = await resident("free-retry");
  assert.equal((await runTurn({ residentId: asked.id, question: "Use your tool.", source: "mcp" }, free.runtime)).ok, true);
  assert.deepEqual(free.calls.map((c) => c.maxOutputTokens), [600, 500]);
});

test("a paid answer that would only say 'out of compute' is refunded, not sold; a free one is still told", async () => {
  const wantsTool = () => recordingModel('TOOL weather {"city":"Valletta"}').runtime;
  const seller = await resident("paid-no-compute", { toolAllowlist: ["weather"], budgetUnits: 1, walletCents: 0 });
  const paid = await runTurn({ residentId: seller.id, question: "What's the weather?", source: "hire" }, wantsTool());
  assert.equal(paid.ok, false);
  if (paid.ok) throw new Error("expected a refusal");
  assert.equal(paid.detail, "paid-no-compute needed a tool for this but has no compute left right now, so the answer was not delivered. Try again later.");
  assert.equal(paid.reason, "budget", "a capacity refusal, so callers can answer 503 with Retry-After");
  assert.equal(paid.refundCounted, true);
  assert.equal((await db.resident.findUniqueOrThrow({ where: { id: seller.id } })).budgetUnits, 1, "the first call's unit comes back");

  const asked = await resident("free-no-compute", { toolAllowlist: ["weather"], budgetUnits: 1, walletCents: 0 });
  const free = await runTurn({ residentId: asked.id, question: "What's the weather?", source: "mcp" }, wantsTool());
  assert.equal(free.ok, true);
  if (free.ok) assert.match(free.answer, /^I wanted to use weather but I'm out of compute for today\./);
});

test("a Commons subcontract, read as a 420-character excerpt, asks for a short answer", async () => {
  const caller = await resident("sub-caller");
  const seller = await resident("sub-seller");
  const model = recordingModel("A short design summary.");
  const result = await subcontractResidentFromCommons(caller, seller.slug, JSON.stringify({ cents: 2, task: "Summarize the design." }), model.runtime);
  assert.ok(result.ok);
  assert.equal(model.calls[0]?.maxOutputTokens, 300);
  assert.match(model.calls[0]?.system ?? "", /under about 120 words/);
});
