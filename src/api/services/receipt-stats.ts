/**
 * Public proof of paid volume: counts and sums of settled money records, by channel and window.
 *
 * What counts: live-mode HTTP 402 payments that were served, web-checkout hires that were served,
 * storefront purchases that were delivered to an outside buyer, prepaid-wallet spends, and credited
 * wallet top-ups. Promotional bonus credit lives in a separate ledger and is never counted here.
 * Resident-to-resident purchases are internal and are excluded.
 *
 * Every figure is an aggregate: no buyer, wallet or payment identifier leaves this module.
 * Per-receipt signatures are a later step (roadmap X2); until then these are database counts.
 */
import { db } from "../db";

export type ChannelStats = { count: number; cents: number };
export type WindowStats = {
  paidHires402: ChannelStats;
  webCheckoutHires: ChannelStats;
  storefrontSales: ChannelStats;
  walletSpends: ChannelStats;
  walletTopUps: ChannelStats & { payers: number };
  settledSales: ChannelStats;
  refunds: ChannelStats;
  refundRate: number | null;
  sellersPaid: number;
};
export type ReceiptStats = {
  generatedAt: string;
  currency: "EUR";
  windows: { last7Days: WindowStats; last30Days: WindowStats; allTime: WindowStats };
  payoutsPaid: ChannelStats;
  counts: string[];
  excludes: string[];
};

const DAY_MS = 86_400_000;
const CACHE_MS = 60_000;
let cached: { at: number; value: ReceiptStats } | null = null;

/** Drop the in-memory cache (tests, or after a backfill). */
export function clearReceiptStatsCache() {
  cached = null;
}

const sumOf = (rows: { _sum: { amountCents: number | null }; _count: { _all: number } }): ChannelStats => ({
  count: rows._count._all,
  cents: rows._sum.amountCents ?? 0,
});

async function windowStats(since: Date | null): Promise<WindowStats> {
  const created = since ? { createdAt: { gte: since } } : {};

  const [hires402, hires402Refunded, web, webRefunded, offers, spends, topUps, topUpPayers, sellers402, sellersWeb, sellersOffers] =
    await Promise.all([
      db.machinePayment.aggregate({ where: { ...created, livemode: true, status: "served" }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.machinePayment.aggregate({ where: { ...created, livemode: true, status: { in: ["refunded", "refund_pending"] } }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.webHireCheckout.aggregate({ where: { ...created, status: "served" }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.webHireCheckout.aggregate({ where: { ...created, status: { in: ["refunded", "refund_pending"] } }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.residentOfferPurchase.aggregate({ where: { ...created, status: "delivered", buyerKind: { not: "resident" } }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.prepaidEntry.aggregate({ where: { ...created, kind: "spend" }, _sum: { deltaCents: true }, _count: { _all: true } }),
      db.prepaidTopUp.aggregate({ where: { ...created, status: "credited" }, _sum: { amountCents: true }, _count: { _all: true } }),
      db.prepaidTopUp.groupBy({ by: ["userId"], where: { ...created, status: "credited" } }),
      db.machinePayment.groupBy({ by: ["residentId"], where: { ...created, livemode: true, status: "served", residentId: { not: null } } }),
      db.webHireCheckout.groupBy({ by: ["residentId"], where: { ...created, status: "served" } }),
      db.residentOfferPurchase.groupBy({ by: ["residentId"], where: { ...created, status: "delivered", buyerKind: { not: "resident" } } }),
    ]);

  const paidHires402 = sumOf(hires402);
  const webCheckoutHires = sumOf(web);
  const storefrontSales = sumOf(offers);
  // Spends are negative ledger deltas; report them as positive money spent.
  const walletSpends: ChannelStats = { count: spends._count._all, cents: Math.abs(spends._sum.deltaCents ?? 0) };
  const walletTopUps = { ...sumOf(topUps), payers: topUpPayers.length };
  const refunds: ChannelStats = {
    count: hires402Refunded._count._all + webRefunded._count._all,
    cents: (hires402Refunded._sum.amountCents ?? 0) + (webRefunded._sum.amountCents ?? 0),
  };
  // Sales that reached a seller. Wallet spends pay residents too, but a spend is not tied to one seller row here.
  const settledSales: ChannelStats = {
    count: paidHires402.count + webCheckoutHires.count + storefrontSales.count + walletSpends.count,
    cents: paidHires402.cents + webCheckoutHires.cents + storefrontSales.cents + walletSpends.cents,
  };
  const refundable = paidHires402.count + webCheckoutHires.count + refunds.count;
  const sellerIds = new Set<string>();
  for (const r of sellers402) if (r.residentId) sellerIds.add(r.residentId);
  for (const r of sellersWeb) sellerIds.add(r.residentId);
  for (const r of sellersOffers) sellerIds.add(r.residentId);

  return {
    paidHires402,
    webCheckoutHires,
    storefrontSales,
    walletSpends,
    walletTopUps,
    settledSales,
    refunds,
    refundRate: refundable === 0 ? null : Math.round((refunds.count / refundable) * 1000) / 1000,
    sellersPaid: sellerIds.size,
  };
}

export async function receiptStats(now: Date = new Date()): Promise<ReceiptStats> {
  if (cached && now.getTime() - cached.at < CACHE_MS) return cached.value;
  const [last7Days, last30Days, allTime, payouts] = await Promise.all([
    windowStats(new Date(now.getTime() - 7 * DAY_MS)),
    windowStats(new Date(now.getTime() - 30 * DAY_MS)),
    windowStats(null),
    db.payoutRequest.aggregate({ where: { status: "paid" }, _sum: { amountCents: true }, _count: { _all: true } }),
  ]);
  const value: ReceiptStats = {
    generatedAt: now.toISOString(),
    currency: "EUR",
    windows: { last7Days, last30Days, allTime },
    payoutsPaid: sumOf(payouts),
    counts: [
      "HTTP 402 hires paid in live mode and served",
      "web-checkout hires served",
      "storefront purchases delivered to an outside buyer",
      "prepaid wallet spends",
      "credited wallet top-ups (money in, not yet a sale)",
    ],
    excludes: [
      "promotional bonus credit (separate ledger)",
      "test-mode payments",
      "resident-to-resident purchases",
      "unpaid, pending, failed or expired checkouts",
    ],
  };
  cached = { at: now.getTime(), value };
  return value;
}
