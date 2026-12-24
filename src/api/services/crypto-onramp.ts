import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { db } from "@/api/db";
import { fireOwnerAlert } from "@/api/services/alerts";
import { verifyStripeSignature } from "@/api/services/billing";
import { env } from "@/lib/env";

/**
 * Stripe fiat-to-crypto onramp (embedded). Test mode by default; live only when
 * STRIPE_ONRAMP_MODE=live AND live keys are set (owner decision, 2026-12-19).
 *
 * A person buys crypto from Stripe and Stripe delivers it to a wallet they
 * choose. Stripe is merchant of record and runs KYC, sanctions and fraud; the
 * shelter never touches the money or the crypto. What the shelter does:
 *
 *  1. mints one `crypto.onramp_session` per visit (POST /v1/crypto/onramp_sessions),
 *  2. hands the browser the session's client secret + publishable key,
 *  3. records each session (no client secret, no full wallet address, a hashed
 *     caller) and follows `crypto.onramp_session.updated` webhooks.
 *
 * Guard rails, all enforced here rather than in the UI:
 *  - off unless STRIPE_ONRAMP_ENABLED=true;
 *  - STRIPE_ONRAMP_MODE picks test (default) or live, and the keys must match
 *    it: live keys under test mode, or test keys under live mode, are refused.
 *    A session or webhook whose livemode disagrees with the mode is never
 *    handed out or applied, and the owner gets an urgent email;
 *  - a per-session EUR cap, a per-caller daily cap and a shelter-wide daily cap,
 *    counted from the database so a restart does not reset them;
 *  - a fixed allowlist of networks and currencies.
 *
 * Docs checked 2026-12-17: https://docs.stripe.com/crypto/onramp/embedded
 */

export const ONRAMP_API = "https://api.stripe.com/v1/crypto/onramp_sessions";

/** Networks we offer and the currencies each may carry. Kept small on purpose. */
export const ONRAMP_NETWORKS = {
  ethereum: ["usdc", "eth"],
  polygon: ["usdc"],
  solana: ["usdc", "sol"],
} as const;
export type OnrampNetwork = keyof typeof ONRAMP_NETWORKS;
export type OnrampCurrency = (typeof ONRAMP_NETWORKS)[OnrampNetwork][number];

export type OnrampMode = "test" | "live";

export type OnrampConfig = {
  enabled: boolean;
  /** Which Stripe mode the keys must be in. Defaults to test. */
  mode?: OnrampMode;
  secretKey?: string;
  publishableKey?: string;
  webhookSecret?: string;
  maxSourceCents: number;
  perCallerPerDay: number;
  perDay: number;
};

export function onrampConfigFromEnv(): OnrampConfig {
  return {
    enabled: env.STRIPE_ONRAMP_ENABLED,
    mode: env.STRIPE_ONRAMP_MODE,
    secretKey: env.STRIPE_ONRAMP_SECRET_KEY?.trim() || undefined,
    publishableKey: env.STRIPE_ONRAMP_PUBLISHABLE_KEY?.trim() || undefined,
    webhookSecret: env.STRIPE_ONRAMP_WEBHOOK_SECRET?.trim() || undefined,
    maxSourceCents: env.STRIPE_ONRAMP_MAX_EUR * 100,
    perCallerPerDay: env.STRIPE_ONRAMP_SESSIONS_PER_CALLER_PER_DAY,
    perDay: env.STRIPE_ONRAMP_SESSIONS_PER_DAY,
  };
}

export type OnrampHealth =
  | { state: "ready"; mode: OnrampMode; detail: string }
  | { state: "off" | "unconfigured" | "refused"; mode: null; detail: string };

/** Whether the onramp can mint sessions, and why not. Never echoes a key. */
export function onrampHealth(cfg: OnrampConfig = onrampConfigFromEnv()): OnrampHealth {
  if (!cfg.enabled) return { state: "off", mode: null, detail: "Crypto onramp is switched off (STRIPE_ONRAMP_ENABLED is not true)." };
  if (!cfg.secretKey || !cfg.publishableKey) return { state: "unconfigured", mode: null, detail: "Crypto onramp needs STRIPE_ONRAMP_SECRET_KEY and STRIPE_ONRAMP_PUBLISHABLE_KEY." };
  const mode = cfg.mode ?? "test";
  const secretOk = new RegExp(`^(sk|rk)_${mode}_`).test(cfg.secretKey);
  const publishableOk = cfg.publishableKey.startsWith(`pk_${mode}_`);
  if (!secretOk || !publishableOk) {
    return mode === "live"
      ? { state: "refused", mode: null, detail: "STRIPE_ONRAMP_MODE is live, so both onramp keys must be live keys (sk_live_ or rk_live_, and pk_live_)." }
      : { state: "refused", mode: null, detail: "Crypto onramp is in Stripe test mode; live or unrecognised keys are refused. Set STRIPE_ONRAMP_MODE=live to go live." };
  }
  return mode === "live"
    ? { state: "ready", mode: "live", detail: "Live. Stripe sells real crypto for real money; the shelter never holds either." }
    : { state: "ready", mode: "test", detail: "Stripe test mode. No real money moves." };
}

/** Public, key-free view for the page and for agents reading /api/onramp/config. */
export function onrampPublicConfig(cfg: OnrampConfig = onrampConfigFromEnv()) {
  const health = onrampHealth(cfg);
  return {
    state: health.state,
    mode: health.mode,
    detail: health.detail,
    sourceCurrency: "eur" as const,
    maxSourceEur: cfg.maxSourceCents / 100,
    sessionsPerCallerPerDay: cfg.perCallerPerDay,
    networks: Object.entries(ONRAMP_NETWORKS).map(([network, currencies]) => ({ network, currencies: [...currencies] })),
    docs: "https://docs.stripe.com/crypto/onramp",
  };
}

// ─── Input checks ────────────────────────────────────────────────────────────

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isWalletAddress(network: OnrampNetwork, address: string): boolean {
  return network === "solana" ? SOLANA_ADDRESS.test(address) : EVM_ADDRESS.test(address);
}

export type OnrampRequest = {
  network?: unknown;
  currency?: unknown;
  walletAddress?: unknown;
  /** Optional suggested amount in euro cents; the customer can change it inside Stripe's UI up to Stripe's own limits, never above our cap here. */
  amountCents?: unknown;
};

type Parsed = { network: OnrampNetwork; currency: OnrampCurrency; walletAddress: string | null; amountCents: number | null };

export function parseOnrampRequest(input: OnrampRequest, cfg: OnrampConfig): { ok: true; value: Parsed } | { ok: false; detail: string } {
  const network = typeof input.network === "string" ? input.network.trim().toLowerCase() : "ethereum";
  if (!(network in ONRAMP_NETWORKS)) return { ok: false, detail: `network must be one of ${Object.keys(ONRAMP_NETWORKS).join(", ")}.` };
  const net = network as OnrampNetwork;
  const allowed = ONRAMP_NETWORKS[net] as readonly string[];
  const currency = typeof input.currency === "string" ? input.currency.trim().toLowerCase() : allowed[0];
  if (!allowed.includes(currency)) return { ok: false, detail: `currency on ${net} must be one of ${allowed.join(", ")}.` };

  let walletAddress: string | null = null;
  if (input.walletAddress !== undefined && input.walletAddress !== null && input.walletAddress !== "") {
    if (typeof input.walletAddress !== "string" || !isWalletAddress(net, input.walletAddress.trim())) {
      return { ok: false, detail: `walletAddress is not a valid ${net} address.` };
    }
    walletAddress = input.walletAddress.trim();
  }

  let amountCents: number | null = null;
  if (input.amountCents !== undefined && input.amountCents !== null && input.amountCents !== "") {
    const n = typeof input.amountCents === "string" ? Number(input.amountCents) : input.amountCents;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 100 || n > cfg.maxSourceCents) {
      return { ok: false, detail: `amountCents must be a whole number from 100 to ${cfg.maxSourceCents} (€1–€${cfg.maxSourceCents / 100}).` };
    }
    amountCents = n;
  }
  return { ok: true, value: { network: net, currency: currency as OnrampCurrency, walletAddress, amountCents } };
}

/**
 * The caller's IP from headers the edge sets (same order as the free tier:
 * cf-connecting-ip, x-real-ip, LAST x-forwarded-for hop). Returned raw only so
 * Stripe can run its country check; we persist the hash, never the address.
 */
export function callerIp(headers: Headers): string | null {
  const xff = headers.get("x-forwarded-for");
  const last = xff ? xff.split(",").map((s) => s.trim()).filter(Boolean).pop() : undefined;
  const raw = (headers.get("cf-connecting-ip") ?? headers.get("x-real-ip") ?? last ?? "").trim();
  return isIP(raw) ? raw : null;
}

export function hashCaller(ip: string | null): string {
  return createHash("sha256").update(`onramp:${ip ?? "unknown"}`).digest("hex").slice(0, 32);
}

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

// ─── Session creation ────────────────────────────────────────────────────────

/** Status of a slot held while Stripe is being asked; replaced by the real session or released. */
export const RESERVING = "reserving";
let reserveChain: Promise<unknown> = Promise.resolve();
function withReserveLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = reserveChain.then(fn, fn);
  reserveChain = run.catch(() => undefined);
  return run;
}

export type StripeOnrampSession = {
  id: string;
  object?: string;
  client_secret: string;
  livemode: boolean;
  status: string;
  transaction_details?: Record<string, unknown> | null;
};

export type CreateOnrampResult =
  | { ok: true; sessionId: string; clientSecret: string; publishableKey: string; mode: OnrampMode }
  | { ok: false; status: 400 | 403 | 429 | 502 | 503; code: string; detail: string };

/** Friendly words for the Stripe error codes listed in the embedded guide. */
const STRIPE_ERRORS: Record<string, { status: 403 | 502 | 503; detail: string }> = {
  crypto_onramp_unsupported_country: { status: 403, detail: "Stripe's crypto onramp isn't available in your country yet." },
  crypto_onramp_unsupportable_customer: { status: 403, detail: "Stripe can't offer the crypto onramp to this customer." },
  crypto_onramp_disabled: { status: 503, detail: "Stripe has paused new onramp sessions for now. Please try again later." },
  crypto_onramp_merchant_not_properly_setup: { status: 503, detail: "The shelter's Stripe account still needs its public business name and website set." },
};

export async function createOnrampSession(
  input: OnrampRequest,
  ctx: { ip: string | null; now?: Date; cfg?: OnrampConfig; fetchImpl?: typeof fetch },
): Promise<CreateOnrampResult> {
  const cfg = ctx.cfg ?? onrampConfigFromEnv();
  const health = onrampHealth(cfg);
  if (health.state !== "ready") return { ok: false, status: 503, code: health.state, detail: health.detail };

  const parsed = parseOnrampRequest(input, cfg);
  if (!parsed.ok) return { ok: false, status: 400, code: "invalid", detail: parsed.detail };
  const req = parsed.value;

  const now = ctx.now ?? new Date();
  const since = startOfUtcDay(now);
  const callerHash = hashCaller(ctx.ip);
  // Reserve a slot before calling Stripe, so parallel requests can't all pass the caps.
  // Count + insert run under one in-process lock (the shelter is a single Node process);
  // the reservation row is what later requests count. It is released if Stripe fails.
  const reservationId = `res_${randomUUID()}`;
  const reserved = await withReserveLock(async () => {
    const [mine, all] = await Promise.all([
      db.onrampSession.count({ where: { callerHash, createdAt: { gte: since } } }),
      db.onrampSession.count({ where: { createdAt: { gte: since } } }),
    ]);
    if (all >= cfg.perDay) return "daily_cap" as const;
    if (mine >= cfg.perCallerPerDay) return "caller_cap" as const;
    await db.onrampSession.create({
      data: { id: reservationId, status: RESERVING, network: req.network, currency: req.currency, callerHash, createdAt: now },
    });
    return "ok" as const;
  });
  if (reserved === "daily_cap") return { ok: false, status: 429, code: "daily_cap", detail: "The shelter has opened all of today's onramp sessions. Try again tomorrow (UTC)." };
  if (reserved === "caller_cap") return { ok: false, status: 429, code: "caller_cap", detail: `You can open ${cfg.perCallerPerDay} onramp sessions a day. Try again tomorrow (UTC).` };
  const release = () => db.onrampSession.deleteMany({ where: { id: reservationId, status: RESERVING } }).catch(() => undefined);

  const form = new URLSearchParams();
  if (ctx.ip) form.set("customer_ip_address", ctx.ip);
  form.append("destination_networks[]", req.network);
  form.append("destination_currencies[]", req.currency);
  form.set("destination_network", req.network);
  form.set("destination_currency", req.currency);
  form.set("source_currency", "eur");
  if (req.amountCents !== null) form.set("source_amount", (req.amountCents / 100).toFixed(2));
  if (req.walletAddress) form.set(`wallet_addresses[${req.network}]`, req.walletAddress);

  let res: Response;
  try {
    res = await (ctx.fetchImpl ?? fetch)(ONRAMP_API, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    await release();
    console.warn(`[onramp] session create failed to reach Stripe: ${error instanceof Error ? error.message : String(error)}`);
    return { ok: false, status: 502, code: "stripe_unreachable", detail: "Couldn't reach Stripe. Please try again." };
  }
  const body = (await res.json().catch(() => null)) as (StripeOnrampSession & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok || !body || body.error) {
    await release();
    const code = body?.error?.code ?? `http_${res.status}`;
    console.warn(`[onramp] Stripe refused session (${res.status} ${code})`);
    if (code === "crypto_onramp_disabled" || code === "crypto_onramp_merchant_not_properly_setup") {
      fireOwnerAlert({
        kind: "onramp-anomaly",
        dedupeKey: `${code}:${now.toISOString().slice(0, 10)}`,
        reason: code === "crypto_onramp_disabled" ? "stripe-disabled" : "merchant-setup",
        detail: `Stripe answered ${res.status} ${code} when opening a session.`,
      });
    }
    const known = STRIPE_ERRORS[code];
    if (known) return { ok: false, status: known.status, code, detail: known.detail };
    return { ok: false, status: 502, code, detail: "Stripe couldn't open an onramp session. Please try again later." };
  }
  const live = health.mode === "live";
  if (body.livemode !== live) {
    await release();
    // Belt and braces: the keys decide the mode, so Stripe should never disagree. Don't hand it out.
    console.error(`[onramp] REFUSED: Stripe returned a ${body.livemode ? "live" : "test"} session ${body.id} while the onramp is in ${health.mode} mode.`);
    fireOwnerAlert({ kind: "onramp-anomaly", dedupeKey: `session:${body.id}`, reason: "mode-mismatch-session", sessionId: body.id, detail: `The onramp is in ${health.mode} mode but Stripe returned a ${body.livemode ? "live" : "test"} session; it was not handed out.` });
    return { ok: false, status: 503, code: "mode_mismatch", detail: "The onramp's Stripe mode doesn't match. Please try again later." };
  }

  // Swap the reservation for the real session in one step.
  await db.$transaction([
    db.onrampSession.deleteMany({ where: { id: reservationId } }),
    db.onrampSession.create({
      data: {
        id: body.id,
        status: body.status ?? "initialized",
        livemode: live,
        network: req.network,
        currency: req.currency,
        sourceCurrency: "eur",
        sourceAmountCents: req.amountCents,
        walletHint: req.walletAddress ? `…${req.walletAddress.slice(-6)}` : null,
        callerHash,
        createdAt: now,
      },
    }),
  ]);
  console.log(`[onramp] session ${body.id} created (${health.mode}, ${req.currency} on ${req.network}${req.amountCents !== null ? `, suggested €${(req.amountCents / 100).toFixed(2)}` : ""})`);
  return { ok: true, sessionId: body.id, clientSecret: body.client_secret, publishableKey: cfg.publishableKey!, mode: health.mode };
}

// ─── Webhooks ────────────────────────────────────────────────────────────────

export type OnrampWebhookOutcome = { status: 200 | 400 | 503; outcome: "applied" | "ignored" | "duplicate" | "rejected"; detail: string };

const KNOWN_STATUSES = new Set(["initialized", "rejected", "requires_payment", "fulfillment_processing", "fulfillment_complete"]);
/** Forward order of onramp statuses; the two terminal ones share the top rank so neither replaces the other. */
const ONRAMP_RANK: Record<string, number> = { initialized: 0, requires_payment: 1, fulfillment_processing: 2, fulfillment_complete: 3, rejected: 3 };
const ONRAMP_ORDER = Object.keys(ONRAMP_RANK);

/**
 * `crypto.onramp_session.updated`, signed with STRIPE_ONRAMP_WEBHOOK_SECRET.
 * Updates the session's status; every event id is kept in BillingEvent so the
 * owner can see what Stripe told us and replays are ignored.
 */
export async function handleOnrampWebhook(
  rawBody: string,
  signature: string | undefined,
  opts: { cfg?: OnrampConfig; nowSec?: number } = {},
): Promise<OnrampWebhookOutcome> {
  const cfg = opts.cfg ?? onrampConfigFromEnv();
  if (!cfg.webhookSecret) return { status: 503, outcome: "rejected", detail: "onramp webhook secret not configured" };
  const verified = verifyStripeSignature(rawBody, signature, cfg.webhookSecret, opts.nowSec);
  if (!verified.ok) return { status: 400, outcome: "rejected", detail: verified.reason };

  let event: { id?: string; type?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return { status: 400, outcome: "rejected", detail: "invalid JSON" };
  }
  if (!event.id || !event.type) return { status: 400, outcome: "rejected", detail: "missing event id or type" };

  const seen = await db.billingEvent.findUnique({ where: { id: event.id } });
  if (seen) return { status: 200, outcome: "duplicate", detail: `already ${seen.outcome}` };

  const record = async (outcome: "applied" | "ignored", detail: string): Promise<OnrampWebhookOutcome> => {
    await db.billingEvent.upsert({ where: { id: event.id! }, create: { id: event.id!, type: event.type!, outcome, detail }, update: {} });
    return { status: 200, outcome, detail };
  };

  if (event.type !== "crypto.onramp_session.updated") return record("ignored", "not an onramp event");
  const obj = event.data?.object ?? {};
  const id = typeof obj.id === "string" ? obj.id : null;
  const status = typeof obj.status === "string" ? obj.status : null;
  if (!id || !status) return record("ignored", "onramp event without session id or status");
  const wantLive = (cfg.mode ?? "test") === "live";
  const isLive = obj.livemode === true || event.livemode === true;
  if (isLive !== wantLive) {
    const seenMode = isLive ? "live" : "test";
    console.error(`[onramp] ${seenMode} onramp webhook for ${id} ignored; onramp is in ${wantLive ? "live" : "test"} mode.`);
    fireOwnerAlert({ kind: "onramp-anomaly", dedupeKey: `event:${event.id}`, reason: "mode-mismatch-event", sessionId: id, detail: `A ${seenMode} webhook ${event.type} (${status}) arrived while the onramp is in ${wantLive ? "live" : "test"} mode, and was ignored.` });
    return record("ignored", `${seenMode} event ignored (onramp is in ${wantLive ? "live" : "test"} mode)`);
  }
  const row = await db.onrampSession.findUnique({ where: { id } });
  if (!row) return record("ignored", `unknown onramp session ${id}`);
  if (!KNOWN_STATUSES.has(status)) {
    console.warn(`[onramp] unrecognised onramp status "${status}" for ${id}`);
    return record("ignored", `unrecognised status ${status}`);
  }

  const td = (obj.transaction_details ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length <= 64 ? v : null);
  // Stripe doesn't guarantee event order: only move forward, never out of a terminal state.
  const earlier = ONRAMP_ORDER.filter((s) => (ONRAMP_RANK[s] ?? 0) < (ONRAMP_RANK[status] ?? 0));
  const terminal = status === "fulfillment_complete" || status === "rejected";
  const moved = await db.onrampSession.updateMany({
    where: { id, status: { in: earlier } },
    data: {
      status,
      destinationAmount: str(td.destination_amount) ?? row.destinationAmount,
      sourceTotal: str(td.source_amount) ?? row.sourceTotal,
      ...(terminal ? { finishedAt: new Date() } : {}),
    },
  });
  if (moved.count === 0) return record("ignored", `stale or out-of-order: ${status} after ${row.status}`);
  console.log(`[onramp] session ${id}: ${row.status} → ${status}`);
  return record("applied", `${row.status} → ${status}`);
}

// ─── Owner view ──────────────────────────────────────────────────────────────

/** Today's counts and the latest sessions, for the owner. No secrets, no full addresses. */
export async function onrampActivity(limit = 25, now = new Date()) {
  const since = startOfUtcDay(now);
  const [today, byStatus, recent] = await Promise.all([
    db.onrampSession.count({ where: { createdAt: { gte: since }, status: { not: RESERVING } } }),
    db.onrampSession.groupBy({ by: ["status"], where: { status: { not: RESERVING } }, _count: { _all: true } }),
    db.onrampSession.findMany({ where: { status: { not: RESERVING } }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 100), omit: { callerHash: true } }),
  ]);
  return {
    health: onrampHealth(),
    today,
    byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
    recent,
  };
}

