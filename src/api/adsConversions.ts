import { createHash } from "node:crypto";

const pixelId = "JkqsuKRwrUDLEztZahUvHw";
const sourceUrl = "https://www.agents.neuraldeep.net/";
const day = 86400000;
export type AdsContext = { consent: true; oppref?: string };
export type VerifiedPayment = { id: string; amount: number; currency: string; plan?: string; timestampMs: number };

export function paymentEvent(p: VerifiedPayment, context: unknown, now = Date.now()) {
  const c = context as Partial<AdsContext> | null;
  if (c?.consent !== true || !p.id || !Number.isSafeInteger(p.amount) || p.amount <= 0 ||
      !/^[A-Z]{3}$/.test(p.currency) || !Number.isSafeInteger(p.timestampMs) ||
      p.timestampMs < now - 7 * day || p.timestampMs > now + 600000) return;
  const oppref = typeof c.oppref === "string" && c.oppref.length > 0 && c.oppref.length <= 2048 ? c.oppref : undefined;
  return {
    id: createHash("sha256").update(pixelId + p.id).digest("hex"),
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

// No exposed RPC for arbitrary event data. Call exclusively after server-side
// Stripe verification. Same id as Pixel, including on retries and page reloads.
// Missing keys, timeouts and API rejection never change billing/wallet outcomes.
export async function reportVerifiedPayment(p: VerifiedPayment, context: unknown): Promise<boolean> {
  const key = process.env.OPENAI_ADS_CONVERSIONS_API_KEY?.trim();
  const event = paymentEvent(p, context);
  if (!key || !event) return false;
  try {
    const reply = await fetch("https://bzr.openai.com/v1/events?pid=" + encodeURIComponent(pixelId), {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ events: [event] }),
      signal: AbortSignal.timeout(2000),
      redirect: "error",
    });
    if (!reply.ok) console.warn("[ads measurement] CAPI HTTP status", reply.status);
    return reply.ok;
  } catch {
    console.warn("[ads measurement] CAPI transport unavailable");
    return false;
  }
}
