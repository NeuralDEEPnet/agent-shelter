import { createHash } from "node:crypto";

const pixelId = "JkqsuKRwrUDLEztZahUvHw";
const sourceUrl = "https://www.agents.neuraldeep.net/";
const day = 86400000;
export type AdsContext = { consent: true; oppref?: string };
export type VerifiedPayment = { id: string; amount: number; currency: string; plan?: string; timestampMs: number };

export function eventIdForPayment(paymentId: string): string {
  return createHash("sha256").update(pixelId + paymentId).digest("hex");
}

function recentTimestampMs(at: Date | null | undefined, now: number): number | undefined {
  if (!(at instanceof Date)) return undefined;
  const ms = at.getTime();
  if (!Number.isSafeInteger(ms) || ms < now - 7 * day || ms > now + 600000) return undefined;
  return ms;
}

export function verifiedPrepaidTopUpPayment(
  row: {
    id: string;
    status: string;
    amountCents: number;
    refundedCents: number;
    paymentIntentId: string | null;
    creditedAt: Date | null;
  } | null,
  expectedAmountCents: number,
  now = Date.now(),
): VerifiedPayment | undefined {
  if (!row || row.status !== "credited") return undefined;
  if (!row.paymentIntentId?.trim()) return undefined;
  if (row.refundedCents !== 0) return undefined;
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents !== expectedAmountCents) return undefined;
  const timestampMs = recentTimestampMs(row.creditedAt, now);
  if (timestampMs === undefined) return undefined;
  return { id: "wallet:" + row.id, amount: row.amountCents, currency: "EUR", timestampMs };
}

export function verifiedNewYearOfferPayment(
  row: {
    id: string;
    status: string;
    paidAmountCents: number;
    refundedPaidCents: number;
    paymentIntentId: string | null;
    claimedAt: Date | null;
  } | null,
  expectedPaidAmountCents = 1000,
  now = Date.now(),
): VerifiedPayment | undefined {
  if (!row || row.status !== "claimed") return undefined;
  if (!row.paymentIntentId?.trim()) return undefined;
  if (row.refundedPaidCents !== 0) return undefined;
  // Strictly report the real €10.00 (1000c) paid cash amount — never the €40 promotional bonus.
  if (row.paidAmountCents !== 1000 || row.paidAmountCents !== expectedPaidAmountCents) return undefined;
  const timestampMs = recentTimestampMs(row.claimedAt, now);
  if (timestampMs === undefined) return undefined;
  return { id: "promo:" + row.id, amount: row.paidAmountCents, currency: "EUR", timestampMs };
}

export function verifiedWebHirePayment(
  row: {
    id: string;
    status: string;
    amountCents: number;
    paymentIntentId: string | null;
    paidAt: Date | null;
    servedAt: Date | null;
  } | null,
  expectedAmountCents: number,
  now = Date.now(),
): VerifiedPayment | undefined {
  if (!row || row.status !== "served") return undefined;
  if (!row.paymentIntentId?.trim()) return undefined;
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents !== expectedAmountCents) return undefined;
  const timestampMs = recentTimestampMs(row.paidAt ?? row.servedAt, now);
  if (timestampMs === undefined) return undefined;
  return { id: "hire:" + row.id, amount: row.amountCents, currency: "EUR", timestampMs };
}

export function verifiedOfferCheckoutPayment(
  row: {
    id: string;
    status: string;
    buyerKind: string;
    amountCents: number;
    paymentIntentId: string | null;
    deliveredAt: Date | null;
  } | null,
  expectedAmountCents: number,
  now = Date.now(),
): VerifiedPayment | undefined {
  if (!row || row.status !== "delivered" || row.buyerKind !== "stripe") return undefined;
  if (!row.paymentIntentId?.trim()) return undefined;
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents !== expectedAmountCents) return undefined;
  const timestampMs = recentTimestampMs(row.deliveredAt, now);
  if (timestampMs === undefined) return undefined;
  return { id: "offer:" + row.id, amount: row.amountCents, currency: "EUR", timestampMs };
}

export function verifiedBountyCheckoutPayment(
  row: {
    id: string;
    status: string;
    amountCents: number;
    paymentIntentId: string | null;
    fundedAt: Date | null;
  } | null,
  expectedAmountCents: number,
  now = Date.now(),
): VerifiedPayment | undefined {
  if (!row || row.status !== "funded") return undefined;
  if (!row.paymentIntentId?.trim()) return undefined;
  if (!Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || row.amountCents !== expectedAmountCents) return undefined;
  const timestampMs = recentTimestampMs(row.fundedAt, now);
  if (timestampMs === undefined) return undefined;
  return { id: "bounty:" + row.id, amount: row.amountCents, currency: "EUR", timestampMs };
}

export function paymentEvent(p: VerifiedPayment, context: unknown, now = Date.now()) {
  const c = context as Partial<AdsContext> | null;
  if (c?.consent !== true || !p.id || !Number.isSafeInteger(p.amount) || p.amount <= 0 ||
      !/^[A-Z]{3}$/.test(p.currency) || !Number.isSafeInteger(p.timestampMs) ||
      p.timestampMs < now - 7 * day || p.timestampMs > now + 600000) return;
  const oppref = typeof c.oppref === "string" && c.oppref.length > 0 && c.oppref.length <= 2048 ? c.oppref : undefined;
  return {
    id: eventIdForPayment(p.id),
    type: p.plan ? "subscription_created" : "order_created",
    timestamp_ms: p.timestampMs,
    action_source: "web",
    source_url: sourceUrl,
    ...(oppref ? { oppref } : {}),
    opt_out: true,
    data: { type: p.plan ? "plan_enrollment" : "contents", amount: p.amount, currency: p.currency,
      ...(p.plan ? { plan_id: p.plan } : {}) },
  };
}

export type CapiReportResult = {
  ok: boolean;
  status: number | null;
  body?: string;
  eventId?: string;
};

// Internal-only helper supporting validateOnly=true for safe verification scripts.
// NEVER expose validateOnly via public RPC.
export async function reportVerifiedPaymentDetailed(
  p: VerifiedPayment,
  context: unknown,
  options?: { validateOnly?: boolean },
): Promise<CapiReportResult> {
  const key = process.env.OPENAI_ADS_CONVERSIONS_API_KEY?.trim();
  const event = paymentEvent(p, context);
  if (!key || !event) return { ok: false, status: null, eventId: event?.id };
  const validateOnly = options?.validateOnly === true;
  const url =
    "https://bzr.openai.com/v1/events?pid=" +
    encodeURIComponent(pixelId) +
    (validateOnly ? "&validate_only=true" : "");
  const payload = validateOnly ? { events: [event], validate_only: true } : { events: [event] };
  try {
    const reply = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
      redirect: "error",
    });
    const body = await reply.text().catch(() => undefined);
    if (!reply.ok) console.warn("[ads measurement] CAPI HTTP status", reply.status);
    return { ok: reply.ok, status: reply.status, body, eventId: event.id };
  } catch {
    console.warn("[ads measurement] CAPI transport unavailable");
    return { ok: false, status: null, eventId: event.id };
  }
}

// No exposed RPC for arbitrary event data. Call exclusively after server-side
// Stripe verification. Same id as Pixel, including on retries and page reloads.
// Missing keys, timeouts and API rejection never change billing/wallet outcomes.
export async function reportVerifiedPayment(p: VerifiedPayment, context: unknown): Promise<boolean> {
  const res = await reportVerifiedPaymentDetailed(p, context);
  return res.ok;
}
