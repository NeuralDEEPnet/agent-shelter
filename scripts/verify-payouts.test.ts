// The creator's share: a claim token at every door, a record only the token opens, and a payout the
// owner makes by hand and the ledger records.
//
//   npm test -- scripts/verify-payouts.test.ts

import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.SHELTER_CLEAN_APPROVAL = "false";
process.env.SHELTER_PAYOUT_MIN_CENTS = "500";

const { db } = await import("../src/api/db");
const shelter = await import("../src/api/services/shelter");
const ledger = await import("../src/api/services/ledger");
const payouts = await import("../src/api/services/payouts");

const TAG = `pay${Date.now().toString(36)}`;
const created: string[] = [];

after(async () => {
  await db.payoutRequest.deleteMany({ where: { residentId: { in: created } } });
  await db.ledgerEntry.deleteMany({ where: { residentId: { in: created } } });
  await db.auditEvent.deleteMany({ where: { residentId: { in: created } } });
  await db.intakeReview.deleteMany({ where: { residentId: { in: created } } });
  await db.wallet.deleteMany({ where: { residentId: { in: created } } });
  await db.resident.deleteMany({ where: { id: { in: created } } });
  await db.$disconnect();
});

async function surrendered(name: string) {
  const out = await shelter.submitIntake({ name, tagline: `${name} turns notes into checklists.`, story: "Here to prove the payout path.", creatorName: "Proof Creator", creatorContact: "https://example.com/proof", license: "MIT", attestation: true, agreementVersion: "shelter-surrender/1", creatorSharePct: 10, spec: { kind: "agent", systemPrompt: `You are ${name}. You turn messy meeting notes into a short checklist with an owner and a date for every line.`, skills: ["Checklists"], tools: [], memory: [] } }, { surrenderedBy: null, actor: "agent", enqueue: () => undefined });
  if (!out.ok) throw new Error(JSON.stringify(out));
  created.push(out.residentId);
  return out;
}
const earn = (residentId: string, amountCents: number, n: number) => ledger.settle({ residentId, reference: `test:${TAG}:${residentId}:${n}`, kind: "hire", amountCents, creatorSharePct: 10, note: "test hire" } as never);
const bank = { method: "bank", payeeName: "Proof Creator", destination: "DE00 0000 0000 0000 0000 00" };

test("a surrender hands its creator a claim token once; only that token opens the record, and nothing else tells a wrong token from a wrong slug", async () => {
  const a = await surrendered(`Claimed ${TAG}`);
  const b = await surrendered(`Other ${TAG}`);
  assert.ok(a.claimToken.length >= 30 && a.claimToken !== b.claimToken);
  const stored = (await db.resident.findUniqueOrThrow({ where: { id: a.residentId } })).claimTokenHash;
  assert.ok(stored && stored !== a.claimToken && !stored.includes(a.claimToken), "only a hash is kept");

  const view = await payouts.claimView(a.slug, a.claimToken);
  assert.deepEqual([view?.slug, view?.owedCents, view?.canRequestPayout, view?.payoutMinimumCents], [a.slug, 0, false, 500]);
  for (const [slug, token] of [[a.slug, b.claimToken], [b.slug, a.claimToken], [a.slug, ""], [a.slug, "x".repeat(32)], ["no-such-resident", a.claimToken]] as const) {
    assert.equal(await payouts.claimView(slug, token), null);
    const out = await payouts.requestPayout(slug, token, bank);
    assert.equal(!out.ok && out.reason, "not-found");
  }
  // The owner can re-issue; the old token stops working.
  const fresh = await payouts.issueClaimToken(a.residentId);
  assert.equal(await payouts.claimView(a.slug, a.claimToken), null);
  assert.equal((await payouts.claimView(a.slug, fresh))?.slug, a.slug);
});

test("a payout is asked for once, for what the ledger owes and not a cent the caller names; the owner's 'paid' writes the ledger row", async () => {
  const a = await surrendered(`Earner ${TAG}`);
  await earn(a.residentId, 3_000, 1); // 10 % of 30.00 is 3.00: under the minimum
  const early = await payouts.requestPayout(a.slug, a.claimToken, bank);
  assert.equal(!early.ok && early.reason, "below-minimum");
  assert.equal(await db.payoutRequest.count({ where: { residentId: a.residentId } }), 0, "a refused request leaves no row");
  const invalid = await payouts.requestPayout(a.slug, a.claimToken, { method: "cash", payeeName: "", destination: "x" });
  assert.equal(!invalid.ok && invalid.reason, "invalid");

  await earn(a.residentId, 4_000, 2); // now 7.00
  assert.equal((await payouts.claimView(a.slug, a.claimToken))?.canRequestPayout, true);
  // Two requests at the same moment, and an amount smuggled into the body: one request, for 700.
  const both = await Promise.all([payouts.requestPayout(a.slug, a.claimToken, { ...bank, amountCents: 999_999 }), payouts.requestPayout(a.slug, a.claimToken, bank)]);
  assert.deepEqual(both.map((o) => (o.ok ? o.amountCents : o.reason)).sort(), [700, "already-requested"].sort());
  const view = await payouts.claimView(a.slug, a.claimToken);
  assert.deepEqual([view?.canRequestPayout, view?.requests.length, view?.requests[0]?.status], [false, 1, "requested"]);
  assert.ok(!JSON.stringify(view).includes("DE00"), "where the money goes is never read back");

  // The owner sees where to send it, pays by hand, marks it paid.
  const open = (await payouts.openPayoutRequests()).filter((q) => q.residentId === a.residentId);
  assert.deepEqual([open.length, open[0]?.destination, open[0]?.amountCents, open[0]?.owedNowCents], [1, bank.destination, 700, 700]);
  assert.deepEqual(await payouts.settlePayoutRequest(open[0]!.id, "paid", "SEPA 2026-12-10"), { ok: true });
  assert.equal((await payouts.settlePayoutRequest(open[0]!.id, "paid")).ok, false, "a request is settled once");
  const after = await payouts.claimView(a.slug, a.claimToken);
  assert.deepEqual([after?.owedCents, after?.paidOutCents, after?.requests[0]?.status, after?.canRequestPayout], [0, 700, "paid", false]);
  assert.equal(await db.ledgerEntry.count({ where: { residentId: a.residentId, party: "creator", kind: "payout", amountCents: -700 } }), 1);
});

test("a declined request pays nothing and frees the creator to ask again; a request the ledger can no longer cover is not paid", async () => {
  const a = await surrendered(`Declined ${TAG}`);
  await earn(a.residentId, 6_000, 1);
  const first = await payouts.requestPayout(a.slug, a.claimToken, bank);
  if (!first.ok) throw new Error(JSON.stringify(first));
  // The owner already paid part of it at the desk, the old way.
  await ledger.recordPayout({ residentId: a.residentId, party: "creator", amountCents: 200, note: "paid at the desk", reference: `test:${TAG}:desk` });
  const short = await payouts.settlePayoutRequest(first.requestId, "paid");
  assert.equal(short.ok, false);
  assert.deepEqual(await payouts.settlePayoutRequest(first.requestId, "declined", "ask again for the new amount"), { ok: true });
  assert.equal((await payouts.claimView(a.slug, a.claimToken))?.owedCents, 400, "nothing was paid by the decline");
  const again = await payouts.requestPayout(a.slug, a.claimToken, bank);
  assert.equal(!again.ok && again.reason, "below-minimum", "400 is under the minimum now");
});
