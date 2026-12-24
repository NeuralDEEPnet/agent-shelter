import Database from "better-sqlite3";
import {
  eventIdForPayment,
  reportVerifiedPaymentDetailed,
  type AdsContext,
  type VerifiedPayment,
} from "./adsConversions";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export type AdsCheckoutKind = "hire" | "promo" | "wallet" | "bounty" | "offer";

export type AdsCheckoutAttributionRecord = {
  checkoutKey: string;
  stripeSessionId: string;
  userId: string | null;
  kind: AdsCheckoutKind;
  oppref: string | null;
  consentedAt: number;
  expiresAt: number;
  reportedAt: number | null;
};

let cachedDb: Database.Database | null = null;
let cachedPath: string | null = null;

function resolveDbPath(overridePath?: string): string {
  if (overridePath) return overridePath;
  const raw = process.env.DB_FILE_NAME?.trim();
  if (!raw) return ":memory:";
  return raw.startsWith("file:") ? raw.slice("file:".length) : raw;
}

function getDb(overridePath?: string): Database.Database {
  const target = resolveDbPath(overridePath);
  if (cachedDb && cachedPath === target && cachedDb.open) return cachedDb;
  if (cachedDb && cachedDb.open) {
    try { cachedDb.close(); } catch { /* ignore */ }
  }
  const db = new Database(target);
  try {
    if (target !== ":memory:") {
      db.pragma("journal_mode = WAL");
      db.pragma("busy_timeout = 5000");
    }
  } catch { /* ignore pragma errors on read-only/memory DBs */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS nd_ads_checkout_attribution (
      checkout_key TEXT PRIMARY KEY,
      stripe_session_id TEXT NOT NULL,
      user_id TEXT,
      kind TEXT NOT NULL,
      oppref TEXT,
      consented_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      reported_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_nd_ads_checkout_session
      ON nd_ads_checkout_attribution (stripe_session_id);
    CREATE INDEX IF NOT EXISTS idx_nd_ads_checkout_user
      ON nd_ads_checkout_attribution (user_id);
    CREATE TABLE IF NOT EXISTS nd_ads_reported_events (
      event_id TEXT PRIMARY KEY,
      checkout_key TEXT,
      event_type TEXT NOT NULL,
      reported_at INTEGER NOT NULL
    );
  `);
  cachedDb = db;
  cachedPath = target;
  return db;
}

export function _resetAdsAttributionDbForTests() {
  if (cachedDb && cachedDb.open) {
    try { cachedDb.close(); } catch { /* ignore */ }
  }
  cachedDb = null;
  cachedPath = null;
}

function cleanOppref(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 && raw.length <= 2048 ? raw : null;
}

export function recordConsentedCheckoutAttribution(input: {
  checkoutKey: string;
  stripeSessionId: string;
  userId?: string | null;
  kind: AdsCheckoutKind;
  ads?: AdsContext | null;
  now?: number;
  dbPath?: string;
}): boolean {
  if (!input.ads || input.ads.consent !== true) return false;
  if (!input.checkoutKey || !input.stripeSessionId) return false;
  const now = input.now ?? Date.now();
  try {
    const db = getDb(input.dbPath);
    db.prepare("DELETE FROM nd_ads_checkout_attribution WHERE expires_at <= ?").run(now);
    const oppref = cleanOppref(input.ads.oppref);
    db.prepare(`
      INSERT INTO nd_ads_checkout_attribution
        (checkout_key, stripe_session_id, user_id, kind, oppref, consented_at, expires_at, reported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(checkout_key) DO UPDATE SET
        stripe_session_id = excluded.stripe_session_id,
        oppref = COALESCE(nd_ads_checkout_attribution.oppref, excluded.oppref)
      WHERE nd_ads_checkout_attribution.reported_at IS NULL
    `).run(
      input.checkoutKey,
      input.stripeSessionId,
      input.userId ?? null,
      input.kind,
      oppref,
      now,
      now + THIRTY_DAYS_MS,
    );
    return true;
  } catch {
    return false;
  }
}

export function revokeUserAdsAttribution(userId: string, dbPath?: string): number {
  if (!userId) return 0;
  try {
    const db = getDb(dbPath);
    const info = db
      .prepare("DELETE FROM nd_ads_checkout_attribution WHERE user_id = ? AND reported_at IS NULL")
      .run(userId);
    return Number(info.changes ?? 0);
  } catch {
    return 0;
  }
}

export function findConsentedCheckoutAttribution(input: {
  checkoutKey?: string | null;
  stripeSessionId?: string | null;
  now?: number;
  dbPath?: string;
}): AdsCheckoutAttributionRecord | null {
  const now = input.now ?? Date.now();
  try {
    const db = getDb(input.dbPath);
    type Row = {
      checkout_key: string;
      stripe_session_id: string;
      user_id: string | null;
      kind: AdsCheckoutKind;
      oppref: string | null;
      consented_at: number;
      expires_at: number;
      reported_at: number | null;
    };
    let row: Row | undefined;
    if (input.checkoutKey) {
      row = db
        .prepare("SELECT * FROM nd_ads_checkout_attribution WHERE checkout_key = ?")
        .get(input.checkoutKey) as Row | undefined;
    }
    if (!row && input.stripeSessionId) {
      row = db
        .prepare("SELECT * FROM nd_ads_checkout_attribution WHERE stripe_session_id = ?")
        .get(input.stripeSessionId) as Row | undefined;
    }
    if (!row) return null;
    if (row.expires_at <= now) return null;
    return {
      checkoutKey: row.checkout_key,
      stripeSessionId: row.stripe_session_id,
      userId: row.user_id,
      kind: row.kind,
      oppref: row.oppref,
      consentedAt: row.consented_at,
      expiresAt: row.expires_at,
      reportedAt: row.reported_at,
    };
  } catch {
    return null;
  }
}

export function isAdsEventReported(paymentId: string, dbPath?: string): boolean {
  if (!paymentId) return false;
  try {
    const db = getDb(dbPath);
    const eventId = eventIdForPayment(paymentId);
    const row = db
      .prepare("SELECT 1 AS found FROM nd_ads_reported_events WHERE event_id = ?")
      .get(eventId) as { found: number } | undefined;
    return Boolean(row?.found);
  } catch {
    return false;
  }
}

export function markAdsEventReported(input: {
  paymentId: string;
  eventType: "order_created" | "subscription_created";
  checkoutKey?: string | null;
  now?: number;
  dbPath?: string;
}): void {
  const now = input.now ?? Date.now();
  try {
    const db = getDb(input.dbPath);
    const eventId = eventIdForPayment(input.paymentId);
    db.prepare(`
      INSERT OR IGNORE INTO nd_ads_reported_events (event_id, checkout_key, event_type, reported_at)
      VALUES (?, ?, ?, ?)
    `).run(eventId, input.checkoutKey ?? input.paymentId, input.eventType, now);
    db.prepare(`
      UPDATE nd_ads_checkout_attribution
      SET reported_at = COALESCE(reported_at, ?), oppref = NULL
      WHERE checkout_key = ?
    `).run(now, input.checkoutKey ?? input.paymentId);
  } catch {
    /* Measurement persistence must never interrupt fulfillment. */
  }
}

/**
 * Deduplicated server-side CAPI delivery for both checkout-return and webhook paths.
 * Never double-sends CAPI once reported; always safe to call after Stripe verification.
 */
export async function reportDedupedVerifiedPayment(
  measurement: VerifiedPayment,
  context: AdsContext | null | undefined,
  options?: { checkoutKey?: string | null; now?: number; dbPath?: string; validateOnly?: boolean },
): Promise<{ sent: boolean; deduplicated: boolean; status: number | null; eventId?: string }> {
  if (!context || context.consent !== true) {
    return { sent: false, deduplicated: false, status: null };
  }
  const eventId = eventIdForPayment(measurement.id);
  if (!options?.validateOnly && isAdsEventReported(measurement.id, options?.dbPath)) {
    return { sent: false, deduplicated: true, status: null, eventId };
  }
  const res = await reportVerifiedPaymentDetailed(measurement, context, {
    validateOnly: options?.validateOnly,
  });
  if (res.ok && !options?.validateOnly) {
    markAdsEventReported({
      paymentId: measurement.id,
      eventType: measurement.plan ? "subscription_created" : "order_created",
      checkoutKey: options?.checkoutKey ?? measurement.id,
      now: options?.now,
      dbPath: options?.dbPath,
    });
  }
  return { sent: res.ok, deduplicated: false, status: res.status, eventId: res.eventId ?? eventId };
}

/**
 * Stripe webhook CAPI trigger for one-time paid Agent Shelter orders.
 * Strictly requires livemode=true, payment_status="paid", positive amount_total,
 * valid non-expired consented attribution, and a server-verified DB payment receipt.
 */
export async function reportWebhookOrderConversion(input: {
  eventLivemode?: boolean;
  session: {
    id?: string;
    livemode?: boolean;
    payment_status?: string;
    amount_total?: number | null;
    currency?: string | null;
  };
  measurement: VerifiedPayment | undefined;
  checkoutKey: string;
  now?: number;
  dbPath?: string;
}): Promise<{ sent: boolean; deduplicated: boolean; reason?: string; status?: number | null; eventId?: string }> {
  if (input.eventLivemode !== true) {
    return { sent: false, deduplicated: false, reason: "non-livemode" };
  }
  if (input.session.livemode !== undefined && input.session.livemode !== true) {
    return { sent: false, deduplicated: false, reason: "session-non-livemode" };
  }
  if (input.session.payment_status !== "paid") {
    return { sent: false, deduplicated: false, reason: "unpaid" };
  }
  if (
    typeof input.session.amount_total !== "number" ||
    !Number.isSafeInteger(input.session.amount_total) ||
    input.session.amount_total <= 0
  ) {
    return { sent: false, deduplicated: false, reason: "non-positive-amount" };
  }
  if (!input.measurement || input.measurement.plan) {
    return { sent: false, deduplicated: false, reason: "invalid-order-receipt" };
  }
  if (
    typeof input.session.currency === "string" &&
    input.session.currency.toUpperCase() !== input.measurement.currency
  ) {
    return { sent: false, deduplicated: false, reason: "currency-mismatch" };
  }
  if (input.session.amount_total < input.measurement.amount) {
    return { sent: false, deduplicated: false, reason: "amount-mismatch" };
  }
  const now = input.now ?? Date.now();
  const attr = findConsentedCheckoutAttribution({
    checkoutKey: input.checkoutKey,
    stripeSessionId: input.session.id ?? null,
    now,
    dbPath: input.dbPath,
  });
  if (!attr) {
    return { sent: false, deduplicated: false, reason: "no-consented-attribution" };
  }
  if (attr.reportedAt !== null) {
    return {
      sent: false,
      deduplicated: true,
      reason: "already-reported",
      eventId: eventIdForPayment(input.measurement.id),
    };
  }
  const ctx: AdsContext = {
    consent: true,
    ...(attr.oppref ? { oppref: attr.oppref } : {}),
  };
  const out = await reportDedupedVerifiedPayment(input.measurement, ctx, {
    checkoutKey: attr.checkoutKey,
    now,
    dbPath: input.dbPath,
  });
  return {
    sent: out.sent,
    deduplicated: out.deduplicated,
    status: out.status,
    eventId: out.eventId,
  };
}
