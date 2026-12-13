import { after, before, test } from "node:test";
import assert from "node:assert/strict";

process.env.STRIPE_WEBHOOK_SECRET = "whsec_offline_bounty_refund";
const { db } = await import("../src/api/db");
const { configureMachinePayments } = await import("../src/api/mppClient");
const { bountyHousekeeping, cancelBounty } = await import("../src/api/services/bounties");
const { confirmBountyFundingCheckout, fundBountyFromPrepaidWallet } = await import("../src/api/services/payments");
const { processWebhook, signForTest } = await import("../src/api/services/billing");
const { requestCheckoutRefund } = await import("../src/api/services/bounty-refunds");

const buyer = `bounty-refund-proof-${Date.now()}`;
const ids: string[] = [];
const requests: string[] = [];
const fake = configureMachinePayments({ env: {} });
const stripe = { refunds: { create: async (params: Record<string, unknown>, options?: Record<string, unknown>) => {
  assert.equal(options?.idempotencyKey, `mpp_refund_${params.payment_intent}`);
  requests.push(String(params.payment_intent));
  return { id: "re_offline" };
} } };
fake.stripe = stripe;
before(async () => {
  await db.user.create({ data: { id: buyer, prepaidAccount: { create: { balanceCents: 500 } } } });
});
after(async () => {
  await db.prepaidEntry.deleteMany({ where: { userId: buyer } });
  await db.prepaidAccount.deleteMany({ where: { userId: buyer } });
  await db.bountyCheckout.deleteMany({ where: { bountyId: { in: ids } } });
  await db.bounty.deleteMany({ where: { id: { in: ids } } });
  await db.ledgerEntry.deleteMany({ where: { OR: ids.map(id => ({ reference: { contains: id } })) } });
  await db.billingEvent.deleteMany({ where: { id: { startsWith: buyer } } });
  await db.auditEvent.deleteMany({ where: { OR: ids.map(id => ({ detail: { contains: id } })) } });
  await db.user.delete({ where: { id: buyer } });
  await db.$disconnect();
});
async function proposal() {
  const b = await db.bounty.create({ data: { title: "Test", brief: "Draft a brief checklist for designers.", posterKind: "user", rewardCents: 80 } });
  ids.push(b.id);
  return b.id;
}
async function checkout(bountyId: string, suffix = "a") {
  const id = `${bountyId}-checkout-${suffix}`;
  return db.bountyCheckout.create({ data: { id, bountyId, amountCents: 80, tokenHash: id, checkoutSessionId: `cs_${id}` } });
}
async function pay(id: string, pi = `pi_${id}`) {
  const out = await confirmBountyFundingCheckout({
    bountyCheckoutId: id, auth: { internalWebhook: true },
    sessionSnapshot: { id: `cs_${id}`, payment_intent: pi, payment_status: "paid", currency: "eur", amount_total: 80 },
  });
  assert.ok(out.ok);
  return out.status;
}
async function refunded(id: string, amount: number) {
  const body = JSON.stringify({ type: "charge.refunded", id: `${buyer}-${id}-${amount}`, data: { object: { payment_intent: `pi_${id}`, amount_refunded: amount } } });
  return processWebhook({ body, headers: { "stripe-signature": signForTest(body, process.env.STRIPE_WEBHOOK_SECRET!) } });
}
async function balance() { return (await db.prepaidAccount.findUniqueOrThrow({ where: { userId: buyer } })).balanceCents; }
async function assertNoTreasuryGain(id: string) {
  const entries = await db.ledgerEntry.findMany({ where: { party: "shelter", reference: { contains: id } } });
  assert.equal(entries.reduce((sum, e) => sum + e.amountCents, 0), 0);
  assert.equal(entries.some(e => e.reference === `bounty:${id}:refund`), false);
}

test("prepaid cancellation and expiry restore the payer once, even on replay", async () => {
  for (const reason of ["cancel", "expire"]) {
    const id = await proposal();
    const fund = () => fundBountyFromPrepaidWallet({ bountyId: id, userId: buyer });
    assert.ok((await fund()).ok);
    assert.equal((await fund()).ok, false);
    assert.equal(await balance(), 420);
    if (reason === "cancel") {
      assert.ok((await cancelBounty(id, reason)).ok);
      assert.equal((await cancelBounty(id, reason)).ok, false);
    } else {
      await db.bounty.update({ where: { id }, data: { expiresAt: new Date(0) } });
      await bountyHousekeeping();
      await bountyHousekeeping();
    }
    assert.equal(await balance(), 500);
    assert.equal(await db.prepaidEntry.count({ where: { reference: `bounty-refund:${id}` } }), 1);
    await assertNoTreasuryGain(id);
  }
});

test("a failed ledger write rolls back the opening and wallet debit", async () => {
  const id = await proposal();
  await db.ledgerEntry.create({ data: { reference: `bounty:${id}:escrow`, kind: "bounty-escrow", party: "shelter", amountCents: 0 } });
  await assert.rejects(fundBountyFromPrepaidWallet({ bountyId: id, userId: buyer }));
  assert.equal((await db.bounty.findUniqueOrThrow({ where: { id } })).status, "proposed");
  assert.equal(await balance(), 500);
  await assertNoTreasuryGain(id);
});

test("only the winning card funds the task, with confirmed refunds for both lost race and cancellation", async () => {
  const id = await proposal();
  const a = await checkout(id);
  const b = await checkout(id, "b");
  assert.equal(await pay(a.id), "funded");
  assert.equal(await pay(a.id), "funded");
  assert.equal(await pay(b.id), "refund_pending");
  assert.equal(await pay(b.id), "refund_pending");
  assert.deepEqual(requests, [`pi_${b.id}`]);
  assert.equal((await refunded(b.id, 80)).outcome, "applied");
  assert.equal((await refunded(b.id, 80)).outcome, "duplicate");
  assert.equal(await pay(b.id), "reversed");
  assert.equal((await db.bounty.findUniqueOrThrow({ where: { id } })).status, "open");
  fake.stripe = null;
  assert.ok((await cancelBounty(id, "test")).ok);
  assert.equal(await pay(a.id), "refund_pending");
  assert.ok(await db.auditEvent.findFirst({ where: { action: "bounty-refund-review", detail: { contains: a.id } } }));
  fake.stripe = stripe;
  await requestCheckoutRefund(a.id);
  assert.equal(requests.at(-1), `pi_${a.id}`);
  await refunded(a.id, 40);
  assert.equal(await pay(a.id), "refund_pending");
  assert.equal((await refunded(a.id, 80)).outcome, "applied");
  assert.equal(await pay(a.id), "reversed");
  await requestCheckoutRefund(a.id);
  assert.equal(requests.length, 2);
  await assertNoTreasuryGain(id);
});

test("late card payment on an expired checkout cannot reopen the proposal", async () => {
  const id = await proposal();
  const a = await checkout(id);
  await db.bountyCheckout.update({ where: { id: a.id }, data: { status: "expired" } });
  assert.equal(await pay(a.id), "refund_pending");
  assert.equal((await db.bounty.findUniqueOrThrow({ where: { id } })).status, "proposed");
  assert.equal((await refunded(a.id, 80)).outcome, "applied");
  await assertNoTreasuryGain(id);
});

test("unknown legacy payer is explicitly held for review without crediting treasury", async () => {
  const id = await proposal();
  await db.bounty.update({ where: { id }, data: { funder: "external", status: "open", fundedAt: new Date() } });
  assert.ok((await cancelBounty(id, "test")).ok);
  assert.match((await db.bounty.findUniqueOrThrow({ where: { id } })).statusNote ?? "", /pending owner review/);
  await assertNoTreasuryGain(id);
});
