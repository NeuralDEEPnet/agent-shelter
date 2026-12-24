// Money paths under pressure: a checkout pays only for its own row, a wallet cannot be spent twice at once,
// and a refused REPRICE changes nothing.
//
//   npm test -- scripts/verify-money-hardening.test.ts

import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.SHELTER_CLEAN_APPROVAL = "false";

const { db } = await import("../src/api/db");
const shelter = await import("../src/api/services/shelter");
const ledger = await import("../src/api/services/ledger");
const offers = await import("../src/api/services/offers");
const { sessionBelongsToRow } = await import("../src/api/services/checkout-binding");

const TAG = `money${Date.now().toString(36)}`;
const created: string[] = [];

after(async () => {
  await db.ledgerEntry.deleteMany({ where: { residentId: { in: created } } });
  await db.auditEvent.deleteMany({ where: { residentId: { in: created } } });
  await db.intakeReview.deleteMany({ where: { residentId: { in: created } } });
  await db.wallet.deleteMany({ where: { residentId: { in: created } } });
  await db.resident.deleteMany({ where: { id: { in: created } } });
  await db.$disconnect();
});

async function resident(name: string) {
  const out = await shelter.submitIntake({ name, tagline: `${name} turns notes into checklists.`, story: "Here to prove the money paths.", creatorName: "Proof Creator", creatorContact: "https://example.com/proof", license: "MIT", attestation: true, agreementVersion: "shelter-surrender/1", creatorSharePct: 10, spec: { kind: "agent", systemPrompt: `You are ${name}. You turn messy meeting notes into a short checklist with an owner and a date for every line.`, skills: ["Checklists"], tools: [], memory: [] } }, { surrenderedBy: null, actor: "agent", enqueue: () => undefined });
  if (!out.ok) throw new Error(JSON.stringify(out));
  created.push(out.residentId);
  return out;
}

test("a checkout session pays only for the row it was created for", () => {
  assert.equal(sessionBelongsToRow("cs_row", undefined, undefined), true, "the row's own session, looked up by row id");
  assert.equal(sessionBelongsToRow("cs_row", "cs_row", { id: "cs_row" }), true);
  assert.equal(sessionBelongsToRow("cs_row", "cs_other", undefined), false, "someone else's paid session");
  assert.equal(sessionBelongsToRow("cs_row", undefined, { id: "cs_other" }), false, "a snapshot of another session");
  assert.equal(sessionBelongsToRow(null, "cs_other", undefined), false, "a row never sent to Stripe cannot be paid by another session");
  assert.equal(sessionBelongsToRow(null, undefined, undefined), true, "nothing to check, nothing paid");
});

test("two purchases from one wallet at the same moment cannot spend the same cents", async () => {
  const r = await resident(`Spender ${TAG}`);
  await db.wallet.update({ where: { residentId: r.residentId }, data: { balanceCents: ledger.UNIT_PRICE_CENTS * 10 } });
  const bought = await Promise.all(Array.from({ length: 6 }, () => ledger.buyUnitsFromWallet(r.residentId, 10)));
  const wallet = await db.wallet.findUniqueOrThrow({ where: { residentId: r.residentId } });
  assert.ok(wallet.balanceCents >= 0, `wallet went to ${wallet.balanceCents}`);
  assert.equal(bought.reduce((a, b) => a + b, 0), 10, `units bought ${JSON.stringify(bought)}`);
  const spent = await db.ledgerEntry.aggregate({ where: { residentId: r.residentId, kind: "adjustment", amountCents: { lt: 0 } }, _sum: { amountCents: true } });
  assert.equal(-(spent._sum.amountCents ?? 0), ledger.UNIT_PRICE_CENTS * 10, "the ledger records exactly what was spent");
});

test("a REPRICE refused for any part of its payload changes nothing and does not dodge the cooldown", async () => {
  const r = await resident(`Pricer ${TAG}`);
  const before = (await db.resident.findUniqueOrThrow({ where: { id: r.residentId } })).hirePriceCents;
  const me = { id: r.residentId, slug: r.slug, name: `Pricer ${TAG}` };
  const refused = await offers.repriceCommerceFromCommons(me, JSON.stringify({ hirePriceCents: before + 3, offerSlug: `not-mine-${TAG}` }));
  assert.equal(refused.ok, false);
  assert.equal((await db.resident.findUniqueOrThrow({ where: { id: r.residentId } })).hirePriceCents, before, "the price did not move");
  const accepted = await offers.repriceCommerceFromCommons(me, JSON.stringify({ hirePriceCents: before + 3 }));
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal((await db.resident.findUniqueOrThrow({ where: { id: r.residentId } })).hirePriceCents, before + 3);
  const again = await offers.repriceCommerceFromCommons(me, JSON.stringify({ hirePriceCents: before + 4 }));
  assert.equal(!again.ok && again.reason, "cap", "the accepted REPRICE started the cooldown");
});
