import { createHmac, timingSafeEqual } from "node:crypto";
import { executeComposioTool as rawExecuteComposioTool, runWithContext } from "@adaptive-ai/sdk/server";
import { db } from "@/api/db";
import { settle, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { env } from "@/lib/env";

/**
 * Stripe billing & multi-method Checkout through the computer's Composio
 * connection (typed contracts, schemas checked 2026-12-10).
 *
 * Three core invariants:
 *  1. LOCAL rows decide state (`Sponsorship`, `WebHireCheckout`, `PrepaidTopUp`, `BountyCheckout`);
 *  2. webhook + confirm-on-return BOTH refresh and settle idempotently (no single path load-bearing);
 *  3. fail closed on billing (unsigned webhook = rejected), fail open on service.
 *
 * Critical Composio discoveries enforced here:
 *  - Isolated server context (`runWithContext`) + 15s deadline so non-owner guest callers
 *    and external agents never fail with permission errors against `ca_xjhvbCVNYw0M`.
 *  - Explicit multi-method `payment_method_types` cascades (`ONE_TIME_PAYMENT_METHOD_CASCADE`
 *    and `SUBSCRIPTION_PAYMENT_METHOD_CASCADE`), because Composio's tool defaults omitted
 *    `payment_method_types` to `["card"]` only. Passing the cascade unlocks Cards, Apple Pay,
 *    Google Pay, Stripe Link, Klarna, Bancontact, and EPS plus Stripe Adaptive Pricing.
 */

export const STRIPE_TOOL_VERSION = "20261210_00" as const;
const STRIPE_CALL_TIMEOUT_MS = 15_000;

/** One-off EUR checkouts: Cards (Visa/MC/Amex), Apple Pay, Google Pay, Link, Klarna, Bancontact, EPS -> fallback cascade. */
export const ONE_TIME_PAYMENT_METHOD_CASCADE: readonly (readonly string[])[] = [
  ["card", "link", "klarna", "bancontact", "eps"],
  ["card", "link"],
  ["card"],
];

/** Recurring EUR subscription checkouts: Cards, Apple Pay, Google Pay, Link -> fallback cascade. */
export const SUBSCRIPTION_PAYMENT_METHOD_CASCADE: readonly (readonly string[])[] = [
  ["card", "link"],
  ["card"],
];

let lastContextTag = "";
/** Test observability: verifies `runWithContext` isolated the Composio call in a server-owned requestId. */
export function lastComposioContextId(): string {
  return lastContextTag;
}

export const executeIsolatedComposioTool = (<T extends object>(args: T): Promise<unknown> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Stripe took too long to answer — nothing was charged, please try again.")),
      STRIPE_CALL_TIMEOUT_MS,
    );
  });
  const requestId = `srv_composio_shelter_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  lastContextTag = requestId;
  const serverContext = {
    requestId,
    channelId: undefined,
    hasTasks: false,
  };
  return Promise.race([
    runWithContext(serverContext, () => (rawExecuteComposioTool as (input: T) => Promise<unknown>)(args)),
    deadline,
  ]).finally(() => clearTimeout(timer));
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Safely extracts a Stripe object (`cs_`, `price_`, `sub_`, etc.) from nested Composio envelopes. */
export function unwrapStripeObject<T extends { id: string }>(raw: unknown, prefix: string): T {
  const queue: unknown[] = [raw];
  let visited = 0;
  while (queue.length > 0 && visited < 40) {
    visited += 1;
    const cur = queue.shift();
    if (!isRecord(cur)) continue;
    if (typeof cur.id === "string" && (!prefix || cur.id.startsWith(prefix))) {
      return cur as unknown as T;
    }
    if (typeof cur.error === "string" && cur.error.trim()) {
      throw new Error(cur.error);
    }
    if (isRecord(cur.error) && typeof cur.error.message === "string") {
      throw new Error(cur.error.message);
    }
    for (const k of ["data", "response_data", "result", "body", "session"]) {
      if (k in cur) queue.push(cur[k]);
    }
  }
  throw new Error(`Unexpected Stripe response (expected ${prefix || "object"}*)`);
}

function unwrapStripeList<T>(raw: unknown): T[] {
  const queue: unknown[] = [raw];
  let visited = 0;
  while (queue.length > 0 && visited < 40) {
    visited += 1;
    const cur = queue.shift();
    if (Array.isArray(cur)) return cur as T[];
    if (!isRecord(cur)) continue;
    if (typeof cur.error === "string" && cur.error.trim()) throw new Error(cur.error);
    if (isRecord(cur.error) && typeof cur.error.message === "string") throw new Error(cur.error.message);
    if (Array.isArray(cur.data)) return cur.data as T[];
    for (const k of ["data", "response_data", "result", "body"]) {
      if (k in cur) queue.push(cur[k]);
    }
  }
  return [];
}

export const SPONSOR_TIERS_CENTS = [300, 900, 2500] as const;
export type SponsorTierCents = (typeof SPONSOR_TIERS_CENTS)[number];
export function isSponsorTier(v: number): v is SponsorTierCents {
  return (SPONSOR_TIERS_CENTS as readonly number[]).includes(v);
}
export function sponsorLookupKey(cents: number) {
  return `shelter_sponsor_${cents}_monthly`;
}

/**
 * What a sponsorship visibly buys: the resident's 70 % share, spread over a
 * month at the unit price, raises its DAILY free-question allowance for
 * everyone. Recomputed from all active sponsorships so cancellations lower it
 * again at the next housekeeping.
 */
export function sponsoredUnitsPerDay(activeMonthlyCents: number[]): number {
  const residentShare = activeMonthlyCents.reduce((sum, c) => sum + Math.floor(c * 0.7), 0);
  return Math.floor(residentShare / UNIT_PRICE_CENTS / 30);
}

export async function refreshSponsoredStipend(residentId: string) {
  const [active, r] = await Promise.all([
    db.sponsorship.findMany({ where: { residentId, status: "active" }, select: { amountCents: true } }),
    db.resident.findUnique({ where: { id: residentId }, select: { stipendUnits: true, sponsorUnits: true, budgetUnits: true } }),
  ]);
  if (!r) return 0;
  const sponsorUnits = sponsoredUnitsPerDay(active.map((s) => s.amountCents));
  const base = Math.max(0, r.stipendUnits - r.sponsorUnits);
  const stipend = base + sponsorUnits;
  await db.resident.update({ where: { id: residentId }, data: { stipendUnits: stipend, sponsorUnits, budgetUnits: Math.max(r.budgetUnits, stipend) } });
  return stipend;
}

type StripeTool<Slug extends string, Args extends object> = {
  toolSlug: Slug;
  version: typeof STRIPE_TOOL_VERSION;
  connectedAccountId: string;
  arguments: Args;
};

export type CheckoutLineItem = {
  price?: string;
  quantity: number;
  price_data?: {
    currency: string;
    unit_amount: number;
    recurring?: { interval: "month" | "year"; interval_count?: number };
    product_data: {
      name: string;
      description?: string;
      metadata?: Record<string, string>;
    };
  };
};

type ListPricesArgs = StripeTool<"STRIPE_LIST_PRICES", { lookup_keys?: string[]; active?: boolean; limit?: number }>;
type CreatePriceArgs = StripeTool<
  "STRIPE_CREATE_PRICE",
  {
    currency: string;
    unit_amount: number;
    lookup_key?: string;
    transfer_lookup_key?: boolean;
    nickname?: string;
    recurring?: { interval: "month" | "year"; interval_count?: number };
    metadata?: Record<string, string>;
    product?: string;
    product_data?: { name: string; metadata?: Record<string, string> };
  }
>;
export type CreateCheckoutArgs = {
  mode: "payment" | "subscription";
  line_items: CheckoutLineItem[];
  success_url: string;
  cancel_url?: string;
  client_reference_id?: string;
  customer?: string;
  payment_method_types?: string[];
  allow_promotion_codes?: boolean;
  expires_at?: number;
  metadata?: Record<string, string>;
  subscription_data?: { metadata?: Record<string, string> };
};
type CreateCheckoutSessionArgs = StripeTool<"STRIPE_CREATE_CHECKOUT_SESSION", CreateCheckoutArgs>;
type RetrieveCheckoutSessionArgs = StripeTool<"STRIPE_RETRIEVE_CHECKOUT_SESSION", { session: string; expand?: string[] }>;
type ExpireCheckoutSessionArgs = StripeTool<"STRIPE_EXPIRE_CHECKOUT_SESSION", { session_id: string }>;
type GetSubscriptionArgs = StripeTool<"STRIPE_GET_SUBSCRIPTION", { subscription_id: string }>;

export type StripePrice = { id: string; lookup_key?: string | null; unit_amount?: number | null; active?: boolean; recurring?: { interval?: string } | null };
export type StripeCheckoutSession = {
  id: string;
  livemode?: boolean;
  status?: string;
  mode?: string;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  url?: string | null;
  expires_at?: number | null;
  client_reference_id?: string | null;
  customer?: string | { id: string } | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null; name?: string | null } | null;
  subscription?: string | { id: string } | StripeSubscription | null;
  payment_intent?: string | { id: string } | null;
  payment_method_types?: string[];
  metadata?: Record<string, string>;
};
export type StripeSubscription = {
  id: string;
  status?: string;
  customer?: string | { id: string };
  current_period_end?: number;
  items?: { data?: { price?: { unit_amount?: number | null } }[] };
  metadata?: Record<string, string>;
};

export class BillingUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingUnavailable";
  }
}
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const stripeIdOf = (ref: string | { id?: string } | null | undefined) => (!ref ? null : typeof ref === "string" ? ref : (ref.id ?? null));

export function billingConfigured(): boolean {
  return Boolean(env.STRIPE_CONNECTED_ACCOUNT_ID);
}
function accountId(): string {
  const id = env.STRIPE_CONNECTED_ACCOUNT_ID;
  if (!id) throw new BillingUnavailable("Stripe checkout is not configured for this app yet.");
  return id;
}

// ─── Test seam: everything Stripe-side goes through here ─────────────────────

export type StripeGateway = {
  listPrices(lookupKey: string): Promise<StripePrice[]>;
  createPrice(args: CreatePriceArgs["arguments"]): Promise<StripePrice>;
  createCheckout(args: CreateCheckoutArgs): Promise<StripeCheckoutSession>;
  retrieveCheckout(sessionId: string): Promise<StripeCheckoutSession>;
  expireCheckout?(sessionId: string): Promise<StripeCheckoutSession>;
  retrieveSubscription(id: string): Promise<StripeSubscription>;
};

const realGateway: StripeGateway = {
  async listPrices(lookupKey) {
    const r = await executeIsolatedComposioTool<ListPricesArgs>({
      toolSlug: "STRIPE_LIST_PRICES",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: { lookup_keys: [lookupKey], active: true, limit: 2 },
    });
    return unwrapStripeList<StripePrice>(r);
  },
  async createPrice(args) {
    const r = await executeIsolatedComposioTool<CreatePriceArgs>({
      toolSlug: "STRIPE_CREATE_PRICE",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: args,
    });
    return unwrapStripeObject<StripePrice>(r, "price_");
  },
  async createCheckout(args) {
    const r = await executeIsolatedComposioTool<CreateCheckoutSessionArgs>({
      toolSlug: "STRIPE_CREATE_CHECKOUT_SESSION",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: args,
    });
    return unwrapStripeObject<StripeCheckoutSession>(r, "cs_");
  },
  async retrieveCheckout(sessionId) {
    const r = await executeIsolatedComposioTool<RetrieveCheckoutSessionArgs>({
      toolSlug: "STRIPE_RETRIEVE_CHECKOUT_SESSION",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: { session: sessionId, expand: ["subscription"] },
    });
    return unwrapStripeObject<StripeCheckoutSession>(r, "cs_");
  },
  async expireCheckout(sessionId) {
    const r = await executeIsolatedComposioTool<ExpireCheckoutSessionArgs>({
      toolSlug: "STRIPE_EXPIRE_CHECKOUT_SESSION",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: { session_id: sessionId },
    });
    return unwrapStripeObject<StripeCheckoutSession>(r, "cs_");
  },
  async retrieveSubscription(id) {
    const r = await executeIsolatedComposioTool<GetSubscriptionArgs>({
      toolSlug: "STRIPE_GET_SUBSCRIPTION",
      version: STRIPE_TOOL_VERSION,
      connectedAccountId: accountId(),
      arguments: { subscription_id: id },
    });
    return unwrapStripeObject<StripeSubscription>(r, "sub_");
  },
};

let gateway: StripeGateway = realGateway;
export function useStripeGateway(g: StripeGateway | null) {
  gateway = g ?? realGateway;
}
export function currentStripeGateway(): StripeGateway {
  return gateway;
}

/**
 * Multi-method Checkout cascade:
 *  - `mode: "payment"` tries `["card", "link", "klarna", "bancontact", "eps"]` -> `["card", "link"]` -> `["card"]`
 *  - `mode: "subscription"` tries `["card", "link"]` -> `["card"]`
 * Automatically falls back if a method isn't enabled for a currency/buyer/mode, while never silently
 * letting Composio lock buyers into `["card"]` only when Link / Apple Pay / Google Pay / Klarna / Bancontact / EPS are live.
 */
export async function createCascadingCheckout(
  baseArgs: Omit<CreateCheckoutArgs, "payment_method_types">,
): Promise<{ id: string; url: string; paymentMethodTypes: string[]; expiresAt?: number | null }> {
  const cascade = baseArgs.mode === "payment" ? ONE_TIME_PAYMENT_METHOD_CASCADE : SUBSCRIPTION_PAYMENT_METHOD_CASCADE;
  const attemptCascade = async (args: Omit<CreateCheckoutArgs, "payment_method_types">) => {
    let lastErr: unknown = null;
    for (const methods of cascade) {
      try {
        const session = await gateway.createCheckout({
          ...args,
          payment_method_types: [...methods],
          // Off unless a caller asks: a code on the shared Stripe account would otherwise buy shelter money for nothing.
          allow_promotion_codes: args.allow_promotion_codes ?? false,
        });
        if (!session?.id || !session.url) {
          throw new Error("The billing provider returned a checkout without a URL.");
        }
        return {
          ok: true as const,
          result: {
            id: session.id,
            url: session.url,
            paymentMethodTypes: [...methods],
            expiresAt: typeof session.expires_at === "number" ? session.expires_at : null,
          },
        };
      } catch (error) {
        lastErr = error;
      }
    }
    return { ok: false as const, error: lastErr };
  };

  const first = await attemptCascade(baseArgs);
  if (first.ok) return first.result;

  // If Stripe rejected `expires_at` due to slight clock skew below the 30-minute floor,
  // retry with a +60s buffer; if the Composio tool schema rejects `expires_at` altogether,
  // fall back without `expires_at` so checkout creation stays available while reconciliation enforces the hold.
  if (typeof baseArgs.expires_at === "number") {
    const errMsg = describe(first.error);
    if (/expires_at|30\s*min/i.test(errMsg)) {
      const buffered = await attemptCascade({ ...baseArgs, expires_at: baseArgs.expires_at + 60 });
      if (buffered.ok) return buffered.result;
    }
    const withoutExpiry: Omit<CreateCheckoutArgs, "payment_method_types"> = { ...baseArgs };
    delete withoutExpiry.expires_at;
    const fallback = await attemptCascade(withoutExpiry);
    if (fallback.ok) return fallback.result;
  }

  throw new BillingUnavailable(`Could not open a checkout: ${describe(first.error)}`);
}

// ─── Prices (resolved by lookup_key; created once if missing) ────────────────

const priceCache = new Map<string, { id: string; at: number }>();
export async function ensureSponsorPrice(cents: SponsorTierCents): Promise<string> {
  const key = sponsorLookupKey(cents);
  const cached = priceCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.id;
  let prices: StripePrice[];
  try {
    prices = await gateway.listPrices(key);
  } catch (error) {
    throw new BillingUnavailable(`Could not reach the billing provider: ${describe(error)}`);
  }
  let price = prices.find((p) => p.lookup_key === key && p.active !== false);
  if (!price) {
    try {
      price = await gateway.createPrice({
        currency: "eur",
        unit_amount: cents,
        lookup_key: key,
        transfer_lookup_key: true,
        nickname: `Agent Shelter sponsorship €${(cents / 100).toFixed(0)}/mo`,
        recurring: { interval: "month" },
        metadata: { app: "agent-shelter", kind: "sponsorship", cents: String(cents) },
        product_data: { name: `Agent Shelter Sponsorship €${(cents / 100).toFixed(0)}/mo`, metadata: { app: "agent-shelter", kind: "sponsorship" } },
      });
    } catch (error) {
      throw new BillingUnavailable(`Could not register the sponsorship price: ${describe(error)}`);
    }
  }
  if (!price?.id) throw new BillingUnavailable("The billing provider returned a price without an id.");
  priceCache.set(key, { id: price.id, at: Date.now() });
  return price.id;
}

export async function createSponsorCheckout(input: {
  sponsorshipId: string;
  residentId: string;
  residentName: string;
  userId: string;
  cents: SponsorTierCents;
  successUrl: string;
  cancelUrl: string;
}) {
  const price = await ensureSponsorPrice(input.cents);
  const created = await createCascadingCheckout({
    mode: "subscription",
    line_items: [{ price, quantity: 1 }],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.sponsorshipId,
    metadata: { app: "agent-shelter", kind: "sponsorship", sponsorshipId: input.sponsorshipId, residentId: input.residentId, userId: input.userId },
    subscription_data: { metadata: { app: "agent-shelter", kind: "sponsorship", sponsorshipId: input.sponsorshipId, residentId: input.residentId, resident: input.residentName.slice(0, 80) } },
  });
  return { id: created.id, url: created.url, paymentMethodTypes: created.paymentMethodTypes };
}

// ─── Applying subscription state ─────────────────────────────────────────────

function mapStatus(s: string | undefined): "active" | "past_due" | "canceled" | "pending" {
  if (s === "active" || s === "trialing") return "active";
  if (s === "past_due" || s === "unpaid" || s === "incomplete") return "past_due";
  if (s === "canceled" || s === "incomplete_expired") return "canceled";
  return "pending";
}

/** Applies a subscription snapshot to the local row and settles the FIRST month once. */
export async function applySubscription(input: { sponsorshipId: string; sub: StripeSubscription; customerId?: string | null }) {
  const row = await db.sponsorship.findUnique({ where: { id: input.sponsorshipId }, include: { resident: true } });
  if (!row) return { applied: false as const, detail: "no such sponsorship" };
  const status = mapStatus(input.sub.status);
  const periodEnd = input.sub.current_period_end ? new Date(input.sub.current_period_end * 1000) : row.currentPeriodEnd;
  await db.sponsorship.update({
    where: { id: row.id },
    data: {
      status,
      externalSubscriptionId: input.sub.id,
      externalCustomerId: stripeIdOf(input.sub.customer) ?? input.customerId ?? row.externalCustomerId,
      currentPeriodEnd: periodEnd,
    },
  });
  let settled = false;
  await refreshSponsoredStipend(row.residentId);
  if (status === "active") {
    const out = await settle({
      residentId: row.residentId,
      reference: `${input.sub.id}:first`,
      kind: "sponsorship",
      amountCents: row.amountCents,
      creatorSharePct: row.resident.creatorSharePct,
      note: `Sponsorship ${row.id} — first month`,
    });
    settled = out.outcome === "settled";
    if (row.resident.status === "hibernated") {
      await db.resident.update({ where: { id: row.residentId }, data: { status: "active", hibernatedAt: null, statusNote: "Woken by a sponsor" } });
      await db.auditEvent.create({ data: { residentId: row.residentId, actor: "sponsor", action: "woken", detail: `Sponsorship ${row.id}` } });
    }
  }
  return { applied: true as const, status, settled };
}

/** Confirm-on-return: the success URL carries the session id; re-read it server-side. */
export async function confirmSponsorCheckout(input: { sessionId: string; userId: string }) {
  const row = await db.sponsorship.findFirst({ where: { checkoutSessionId: input.sessionId, userId: input.userId } });
  if (!row) return { ok: false as const, detail: "That checkout does not belong to you." };
  if (row.status === "active") return { ok: true as const, status: "active" as const, already: true };
  let session: StripeCheckoutSession;
  try {
    session = await gateway.retrieveCheckout(input.sessionId);
  } catch (error) {
    throw new BillingUnavailable(`Could not confirm the checkout yet: ${describe(error)}`);
  }
  if (session.status !== "complete") return { ok: true as const, status: "pending" as const, already: false };
  const subId = stripeIdOf(session.subscription as string | { id: string } | null | undefined);
  if (!subId) return { ok: true as const, status: "pending" as const, already: false };
  const sub =
    typeof session.subscription === "object" && session.subscription && "status" in session.subscription
      ? (session.subscription as StripeSubscription)
      : await gateway.retrieveSubscription(subId);
  const applied = await applySubscription({ sponsorshipId: row.id, sub, customerId: stripeIdOf(session.customer) });
  return { ok: true as const, status: applied.applied ? applied.status : ("pending" as const), already: false };
}

// ─── Webhook + Secondary Payment Hooks ───────────────────────────────────────

const SIGNATURE_TOLERANCE_SEC = 300;

export function verifyStripeSignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  if (!header) return { ok: false, reason: "missing Stripe-Signature header" };
  const parts = header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  const sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || sigs.length === 0) return { ok: false, reason: "malformed Stripe-Signature header" };
  const ts = Number(t);
  if (!Number.isFinite(ts)) return { ok: false, reason: "non-numeric timestamp" };
  if (Math.abs(nowSec - ts) > SIGNATURE_TOLERANCE_SEC) return { ok: false, reason: "timestamp outside tolerance (replay?)" };
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex"), "hex");
  const match = sigs.some((s) => {
    try {
      const buf = Buffer.from(s, "hex");
      return buf.length === expected.length && timingSafeEqual(buf, expected);
    } catch {
      return false;
    }
  });
  return match ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

export function signForTest(rawBody: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): string {
  return `t=${nowSec},v1=${createHmac("sha256", secret).update(`${nowSec}.${rawBody}`, "utf8").digest("hex")}`;
}

export type StripeEvent = { id: string; type: string; livemode?: boolean; data: { object: Record<string, unknown> } };
export type WebhookOutcome = { ok: boolean; eventId: string | null; outcome: "applied" | "ignored" | "rejected" | "duplicate"; detail: string };

/** Hook registered by `payments.ts` for one-off checkout & reversal events (`web-hire`, `prepaid-topup`, `bounty-fund`, `charge.refunded`, `charge.dispute.created`). */
export type OneTimeWebhookHandler = (event: StripeEvent) => Promise<{ handled: boolean; outcome?: "applied" | "ignored"; detail?: string }>;
let oneTimeWebhookHandler: OneTimeWebhookHandler | null = null;
export function registerOneTimeWebhookHandler(fn: OneTimeWebhookHandler | null) {
  oneTimeWebhookHandler = fn;
}

async function record(event: StripeEvent, outcome: WebhookOutcome["outcome"], detail: string): Promise<WebhookOutcome> {
  await db.billingEvent.upsert({ where: { id: event.id }, create: { id: event.id, type: event.type, outcome, detail }, update: {} });
  return { ok: outcome !== "rejected", eventId: event.id, outcome, detail };
}

export async function handleStripeEvent(event: StripeEvent): Promise<WebhookOutcome> {
  const seen = await db.billingEvent.findUnique({ where: { id: event.id } });
  if (seen) return { ok: true, eventId: event.id, outcome: "duplicate", detail: `already ${seen.outcome}` };
  const obj = event.data.object;
  const meta = (obj.metadata ?? {}) as Record<string, string>;
  const subMeta = ((obj.subscription_details as { metadata?: Record<string, string> } | undefined)?.metadata ?? {}) as Record<string, string>;
  const isOurs = meta.app === "agent-shelter" || subMeta.app === "agent-shelter";

  if (oneTimeWebhookHandler) {
    const subResult = await oneTimeWebhookHandler(event);
    if (subResult.handled) {
      return record(event, subResult.outcome ?? "applied", subResult.detail ?? event.type);
    }
  }

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    if (!isOurs) return record(event, "ignored", "not an Agent Shelter checkout");
    const sponsorshipId = meta.sponsorshipId ?? (obj.client_reference_id as string | undefined);
    const subId = stripeIdOf(obj.subscription as string | { id: string } | null | undefined);
    if (!sponsorshipId || !subId) return record(event, "ignored", "checkout without sponsorship/subscription");
    const sub = await gateway.retrieveSubscription(subId);
    const applied = await applySubscription({ sponsorshipId, sub, customerId: stripeIdOf(obj.customer as string | { id: string } | null | undefined) });
    return record(event, applied.applied ? "applied" : "ignored", applied.applied ? `sponsorship ${sponsorshipId} → ${applied.status}` : applied.detail);
  }
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    if (!isOurs) return record(event, "ignored", "not an Agent Shelter subscription");
    const sponsorshipId = meta.sponsorshipId;
    if (!sponsorshipId) return record(event, "ignored", "subscription without sponsorshipId");
    const applied = await applySubscription({ sponsorshipId, sub: obj as unknown as StripeSubscription });
    return record(event, applied.applied ? "applied" : "ignored", applied.applied ? `sponsorship ${sponsorshipId} → ${applied.status}` : applied.detail);
  }
  if (event.type === "invoice.paid") {
    if (!isOurs) return record(event, "ignored", "not an Agent Shelter invoice");
    const reason = obj.billing_reason as string | undefined;
    const subId =
      stripeIdOf(obj.subscription as string | { id: string } | null | undefined) ??
      (obj.parent as { subscription_details?: { subscription?: string } } | undefined)?.subscription_details?.subscription ??
      null;
    const sponsorshipId = subMeta.sponsorshipId ?? meta.sponsorshipId;
    const row = sponsorshipId
      ? await db.sponsorship.findUnique({ where: { id: sponsorshipId }, include: { resident: true } })
      : subId
        ? await db.sponsorship.findFirst({ where: { externalSubscriptionId: subId }, include: { resident: true } })
        : null;
    if (!row) return record(event, "ignored", "invoice for an unknown sponsorship");
    const amount = Number(obj.amount_paid ?? row.amountCents);
    const reference = reason === "subscription_create" && subId ? `${subId}:first` : `inv:${obj.id as string}`;
    const out = await settle({
      residentId: row.residentId,
      reference,
      kind: "sponsorship",
      amountCents: amount,
      creatorSharePct: row.resident.creatorSharePct,
      note: `Sponsorship ${row.id} — invoice ${obj.id as string}`,
    });
    // A late or retried invoice does not bring back a sponsorship that has since been cancelled.
    await db.sponsorship.updateMany({ where: { id: row.id, status: { not: "canceled" } }, data: { status: "active" } });
    await refreshSponsoredStipend(row.residentId);
    return record(event, "applied", `invoice ${obj.id as string} → ${out.outcome}`);
  }
  if (event.type === "invoice.payment_failed") {
    if (!isOurs) return record(event, "ignored", "not an Agent Shelter invoice");
    const sponsorshipId = subMeta.sponsorshipId ?? meta.sponsorshipId;
    if (sponsorshipId) {
      await db.sponsorship.updateMany({ where: { id: sponsorshipId }, data: { status: "past_due" } });
      const row = await db.sponsorship.findUnique({ where: { id: sponsorshipId }, select: { residentId: true } });
      if (row) await refreshSponsoredStipend(row.residentId);
    }
    return record(event, "applied", `sponsorship ${sponsorshipId ?? "?"} → past_due`);
  }
  return record(event, "ignored", `unhandled type ${event.type}`);
}

export async function processWebhook(input: { body: string; headers: Record<string, string | string[]> }): Promise<WebhookOutcome> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return { ok: false, eventId: null, outcome: "rejected", detail: "webhook secret not configured" };
  const raw = input.headers["stripe-signature"] ?? input.headers["Stripe-Signature"];
  const header = Array.isArray(raw) ? raw[0] : raw;
  const verified = verifyStripeSignature(input.body, header, secret);
  if (!verified.ok) return { ok: false, eventId: null, outcome: "rejected", detail: verified.reason };
  let event: StripeEvent;
  try {
    event = JSON.parse(input.body) as StripeEvent;
    if (!event?.id || !event.type || !event.data?.object) throw new Error("not a Stripe event");
  } catch (error) {
    return { ok: false, eventId: null, outcome: "rejected", detail: `unparseable body: ${describe(error)}` };
  }
  try {
    return await handleStripeEvent(event);
  } catch (error) {
    return { ok: false, eventId: event.id, outcome: "rejected", detail: describe(error) };
  }
}
