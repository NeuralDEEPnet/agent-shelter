import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/api/db";
import { machineRoutes, PATHS } from "../src/api/machine";
import { clearReceiptStatsCache, receiptStats } from "../src/api/services/receipt-stats";

const marker = randomUUID().slice(0, 10);
const buyer = `receipt-buyer-${marker}`;
const paymentIds: string[] = [];
let residentId = "";

after(async () => {
  await db.machinePayment.deleteMany({ where: { id: { in: paymentIds } } });
  await db.prepaidEntry.deleteMany({ where: { userId: buyer } });
  await db.prepaidTopUp.deleteMany({ where: { userId: buyer } });
  await db.prepaidAccount.deleteMany({ where: { userId: buyer } });
  await db.user.deleteMany({ where: { id: buyer } });
  if (residentId) await db.resident.deleteMany({ where: { id: residentId } });
});

test("receipt stats count only settled live money, report refunds and sellers, and leak no identifiers", async () => {
  const resident = await db.resident.create({
    data: {
      slug: `receipt-seller-${marker}`, name: `Receipt seller ${marker}`, kind: "agent", tagline: "fixture", story: "fixture",
      spec: JSON.stringify({ kind: "agent", systemPrompt: "fixture" }), fingerprint: `fp-${marker}`, creatorName: "Test",
      creatorContact: "test@example.test", license: "MIT", agreementHash: `ag-${marker}`, status: "active", hirePriceCents: 50,
    },
  });
  residentId = resident.id;

  clearReceiptStatsCache();
  const before = (await receiptStats()).windows;

  const pay = async (status: string, livemode: boolean, amountCents: number) => {
    const id = `pi_test_${marker}_${paymentIds.length}`;
    paymentIds.push(id);
    await db.machinePayment.create({ data: { id, product: "hire", amountCents, currency: "eur", scope: "test", livemode, status, residentId } });
  };
  await pay("served", true, 50); // counts
  await pay("served", true, 70); // counts
  await pay("served", false, 999); // test mode: excluded
  await pay("paid", true, 50); // paid but not served yet: excluded
  await pay("refunded", true, 50); // refund

  await db.user.create({ data: { id: buyer, prepaidAccount: { create: { balanceCents: 0 } } } });
  await db.prepaidTopUp.create({ data: { userId: buyer, amountCents: 1000, status: "credited", requestKey: `rk-${marker}-1` } });
  await db.prepaidTopUp.create({ data: { userId: buyer, amountCents: 500, status: "open", requestKey: `rk-${marker}-2` } });
  await db.prepaidEntry.create({ data: { userId: buyer, reference: `spend-${marker}-1`, kind: "spend", deltaCents: -3 } });
  await db.prepaidEntry.create({ data: { userId: buyer, reference: `spend-${marker}-2`, kind: "spend", deltaCents: -2 } });
  await db.prepaidEntry.create({ data: { userId: buyer, reference: `topup-${marker}`, kind: "topup", deltaCents: 1000 } });

  clearReceiptStatsCache();
  const stats = await receiptStats();
  const now = stats.windows;

  for (const window of ["last7Days", "last30Days", "allTime"] as const) {
    const d = (pick: (w: typeof now.allTime) => number) => pick(now[window]) - pick(before[window]);
    assert.equal(d((w) => w.paidHires402.count), 2, `${window} 402 count`);
    assert.equal(d((w) => w.paidHires402.cents), 120, `${window} 402 cents`);
    assert.equal(d((w) => w.refunds.count), 1, `${window} refunds`);
    assert.equal(d((w) => w.refunds.cents), 50);
    assert.equal(d((w) => w.walletSpends.count), 2);
    assert.equal(d((w) => w.walletSpends.cents), 5);
    assert.equal(d((w) => w.walletTopUps.count), 1, "only credited top-ups count");
    assert.equal(d((w) => w.walletTopUps.cents), 1000);
    assert.equal(d((w) => w.settledSales.count), 4);
    assert.equal(d((w) => w.settledSales.cents), 125);
    assert.ok(now[window].sellersPaid >= 1);
    assert.ok(now[window].refundRate !== null && now[window].refundRate! > 0 && now[window].refundRate! < 1);
  }

  const text = JSON.stringify(stats);
  for (const secret of [buyer, residentId, resident.slug, paymentIds[0]]) assert.ok(!text.includes(secret), `stats must not contain ${secret}`);
  assert.equal(stats.currency, "EUR");
  assert.ok(stats.excludes.some((e) => /bonus/.test(e)));
});

test("GET /api/mpp/receipts/stats serves the same aggregate with a short public cache", async () => {
  clearReceiptStatsCache();
  const app = machineRoutes();
  const res = await app.request(PATHS.receiptsStats);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control") ?? "", /max-age=60/);
  const body = await res.json() as { windows: { allTime: { settledSales: { count: number } } } };
  assert.equal(typeof body.windows.allTime.settledSales.count, "number");
  const post = await app.request(PATHS.receiptsStats, { method: "POST" });
  assert.equal(post.status, 405);
});
