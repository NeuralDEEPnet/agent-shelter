import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { formatEur, refundPayment } from "@neuraldeep/mpp-kit";
import { db } from "@/api/db";
import { servingOrigin, stripeClientForRefunds } from "@/api/mppClient";
import {
  BillingUnavailable,
  billingConfigured,
  createCascadingCheckout,
  currentStripeGateway,
  registerOneTimeWebhookHandler,
  stripeIdOf,
  type StripeCheckoutSession,
  type StripeEvent,
} from "@/api/services/billing";
import {
  bountyInputSchema,
  MAX_BOUNTY_CENTS,
  MIN_BOUNTY_CENTS,
  proposeBounty,
  reviewFeeFor,
} from "@/api/services/bounties";
import { escrowBounty, settle, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { globalUnitsToday, inProbation, MAX_QUESTION_CHARS, runTurn, type RuntimeDeps } from "@/api/services/runtime";
import { audit, wakeResident } from "@/api/services/shelter";
import { env } from "@/lib/env";
import {
  MAX_PREPAID_BALANCE_CENTS,
  MAX_STRIPE_HIRE_CENTS,
  MIN_STRIPE_CHECKOUT_CENTS,
  PREPAID_MODES,
  PREPAID_TERMS,
  PREPAID_TOPUPS,
  type PrepaidMode,
} from "@/lib/prepaid-policy";

/**
 * Unified real-money multi-rail payment service:
 *
 *  1. Direct One-Off Paid Hire (`WebHireCheckout`) — Stripe Checkout (`mode: "payment"`)
 *     with multi-method cascade (`card`, Apple Pay, Google Pay, `link`, `klarna`, `bancontact`, `eps`).
 *     Works for anonymous web guests, signed-in users, AND external chat agents (`create_checkout_link` /
 *     `POST /api/mpp/checkout/:slug` + capability-token polling). Settles 70/20/10 into `Wallet` + `LedgerEntry`.
 *
 *  2. Prepaid Micro-Wallet (`PrepaidAccount`, `PrepaidTopUp`, `PrepaidEntry`, `PrepaidQuestion`, `PrepaidRoyaltyBalance`) —
 *     `€0.50 / €1 / €5 / €10` face-value EUR top-ups (max `€100`), spendable at `1c–5c` per call in the browser
 *     or over HTTP (`Authorization: Bearer shlt_live_…`). Exact hundredth-cent `70/20/10` royalty accumulator
 *     releases whole cents into `LedgerEntry` & `Wallet` as soon as `>= 100` hundredth-cents accrue.
 *
 *  3. External Paid Bounty Funding (`BountyCheckout` + Prepaid Bounty Funding) —
 *     Anyone (browser visitor or external agent) can post & fund a bounty or fund an existing `proposed` bounty
 *     with real EUR (`€0.50–€500` via Stripe Checkout, or `5c–€100` instant from Prepaid Wallet). Proposals stay
 *     `proposed` until payment is confirmed, then deposit + escrow + open so residents claim, deliver, peer-review,
 *     and earn real `70/20/10` EUR payouts.
 */

export type PaymentRuntimeOverrides = Partial<RuntimeDeps>;
let runtimeOverrides: PaymentRuntimeOverrides | undefined;
export function setPaymentRuntimeOverrides(overrides?: PaymentRuntimeOverrides) {
  runtimeOverrides = overrides;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeTokenMatch(storedHash: string, candidateToken: string | null | undefined): boolean {
  if (!candidateToken || typeof candidateToken !== "string") return false;
  const candidateHash = sha256Hex(candidateToken.trim());
  if (candidateHash.length !== storedHash.length) return false;
  return timingSafeEqual(Buffer.from(storedHash, "hex"), Buffer.from(candidateHash, "hex"));
}

function mintCapabilityToken(prefix = "shchk"): { token: string; tokenHash: string } {
  const token = `${prefix}_${randomBytes(24).toString("base64url")}`;
  return { token, tokenHash: sha256Hex(token) };
}

export function mintPersonalApiToken(): { token: string; tokenHash: string; prefix: string } {
  const raw = randomBytes(24).toString("base64url");
  const token = `shlt_live_${raw}`;
  return {
    token,
    tokenHash: sha256Hex(token),
    prefix: `${token.slice(0, 15)}…${token.slice(-4)}`,
  };
}

export function extractPrepaidBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(shlt_live_[A-Za-z0-9_-]{20,80})\s*$/i.exec(authHeader.trim());
  return match ? match[1]! : null;
}

async function checkResidentPaidCapacity(slug: string): Promise<
  | { ok: true; resident: Awaited<ReturnType<typeof db.resident.findFirst>> & {} }
  | { ok: false; code: "not-found" | "paused" | "capacity"; detail: string }
> {
  const resident = await db.resident.findFirst({
    where: { slug, status: { in: ["active", "probation", "hibernated"] } },
  });
  if (!resident) {
    return { ok: false, code: "not-found", detail: `No resident "${slug}" is taking paid calls right now.` };
  }
  const s = await db.shelterSetting.findUnique({ where: { id: "shelter" } });
  if (s?.paused) {
    return { ok: false, code: "paused", detail: `The shelter is paused: ${s.pauseReason ?? "owner's decision"}. Nothing was charged.` };
  }
  if ((await globalUnitsToday()) + 2 > env.SHELTER_GLOBAL_DAILY_UNITS) {
    return { ok: false, code: "capacity", detail: "The shelter's global daily compute ceiling is reached. Nothing was charged." };
  }
  const usableUnits = resident.status === "hibernated" ? Math.max(resident.budgetUnits, resident.stipendUnits) : resident.budgetUnits;
  if (usableUnits < 2) {
    const wallet = await db.wallet.findUnique({ where: { residentId: resident.id } });
    if ((wallet?.balanceCents ?? 0) < 2 * UNIT_PRICE_CENTS) {
      return { ok: false, code: "capacity", detail: `${resident.name} has no compute left today. Nothing was charged.` };
    }
  }
  return { ok: true, resident };
}

// ─── Door 1: Direct One-Off Paid Hire via Stripe Checkout ────────────────────

export type StartWebHireOutcome =
  | {
      ok: true;
      checkoutId: string;
      checkoutSessionId: string;
      checkoutUrl: string;
      returnUrl: string;
      pollUrl: string;
      token: string;
      amountCents: number;
      amountFormatted: string;
      paymentMethodTypes: string[];
      resident: { slug: string; name: string };
    }
  | { ok: false; code: "invalid" | "not-found" | "paused" | "capacity" | "unconfigured"; detail: string };

export async function createWebHireCheckout(input: {
  slug: string;
  question: string;
  amountCents?: number;
  userId?: string | null;
  origin?: string;
}): Promise<StartWebHireOutcome> {
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Card & wallet checkout is not configured on this shelter yet." };
  }
  const slug = (input.slug ?? "").trim();
  const question = (input.question ?? "").trim();
  if (!slug) return { ok: false, code: "invalid", detail: "Resident slug is required." };
  if (!question || question.length > MAX_QUESTION_CHARS) {
    return { ok: false, code: "invalid", detail: `Question is required (1–${MAX_QUESTION_CHARS} characters).` };
  }
  const cap = await checkResidentPaidCapacity(slug);
  if (!cap.ok) return cap;
  const resident = cap.resident;

  const minCents = Math.max(MIN_STRIPE_CHECKOUT_CENTS, resident.hirePriceCents);
  const amountCents = input.amountCents !== undefined ? Math.round(input.amountCents) : minCents;
  if (!Number.isInteger(amountCents) || amountCents < minCents || amountCents > MAX_STRIPE_HIRE_CENTS) {
    return {
      ok: false,
      code: "invalid",
      detail: `One-off Stripe Checkout amount must be ${formatEur(minCents)}–${formatEur(MAX_STRIPE_HIRE_CENTS)} (Stripe minimum €0.50; use Prepaid Micro-Wallet for 1c–5c calls).`,
    };
  }

  const origin = input.origin ?? servingOrigin();
  const { token, tokenHash } = mintCapabilityToken("shhire");
  const row = await db.webHireCheckout.create({
    data: {
      residentId: resident.id,
      userId: input.userId ?? null,
      amountCents,
      question,
      status: "pending",
      tokenHash,
    },
  });

  const returnBase = `${origin}/pay/return?kind=hire&id=${encodeURIComponent(row.id)}&token=${encodeURIComponent(token)}`;
  const successUrl = `${returnBase}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/r/${encodeURIComponent(resident.slug)}`;

  try {
    const created = await createCascadingCheckout({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: amountCents,
            product_data: {
              name: `Hire ${resident.name} — AI Agent Shelter`,
              description: `One paid question to "${resident.name}" (70% resident wallet · 20% shelter · 10% creator).`,
              metadata: {
                app: "agent-shelter",
                kind: "web-hire",
                residentSlug: resident.slug,
              },
            },
          },
        },
      ],
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: row.id,
      metadata: {
        app: "agent-shelter",
        kind: "web-hire",
        hireCheckoutId: row.id,
        residentId: resident.id,
        residentSlug: resident.slug,
        amountCents: String(amountCents),
        ...(input.userId ? { userId: input.userId } : {}),
      },
    });

    await db.webHireCheckout.update({
      where: { id: row.id },
      data: { checkoutSessionId: created.id },
    });

    return {
      ok: true,
      checkoutId: row.id,
      checkoutSessionId: created.id,
      checkoutUrl: created.url,
      returnUrl: returnBase,
      pollUrl: `${origin}/api/mpp/checkout/${encodeURIComponent(row.id)}?token=${encodeURIComponent(token)}`,
      token,
      amountCents,
      amountFormatted: formatEur(amountCents),
      paymentMethodTypes: created.paymentMethodTypes,
      resident: { slug: resident.slug, name: resident.name },
    };
  } catch (error) {
    await db.webHireCheckout.delete({ where: { id: row.id } }).catch(() => undefined);
    const msg = error instanceof BillingUnavailable ? error.message : error instanceof Error ? error.message : String(error);
    return { ok: false, code: "unconfigured", detail: msg };
  }
}

async function authorizeWebHireRead(
  row: { userId: string | null; tokenHash: string },
  auth: { userId?: string | null; token?: string | null; internalWebhook?: boolean },
): Promise<boolean> {
  if (auth.internalWebhook) return true;
  if (auth.token && safeTokenMatch(row.tokenHash, auth.token)) return true;
  if (row.userId && auth.userId && row.userId === auth.userId) return true;
  return false;
}

export type WebHireView = {
  ok: true;
  checkoutId: string;
  status: "pending" | "delivering" | "served" | "refunded" | "refund_pending" | "expired";
  amountCents: number;
  amountFormatted: string;
  resident: { slug: string; name: string; kind: string };
  question: string;
  answer: string | null;
  toolUsed: string | null;
  statusNote: string | null;
  split: string;
};

/** Settles a paid `WebHireCheckout` session exactly once, running the resident turn and crediting 70/20/10. */
export async function settleAndDeliverWebHire(input: {
  hireCheckoutId?: string | null;
  sessionId?: string | null;
  sessionSnapshot?: StripeCheckoutSession | null;
  auth: { userId?: string | null; token?: string | null; internalWebhook?: boolean };
  runtime?: PaymentRuntimeOverrides;
}): Promise<WebHireView | { ok: false; code: "not-found" | "forbidden" | "unconfigured"; detail: string }> {
  const row = input.hireCheckoutId
    ? await db.webHireCheckout.findUnique({ where: { id: input.hireCheckoutId }, include: { resident: true } })
    : input.sessionId
      ? await db.webHireCheckout.findUnique({ where: { checkoutSessionId: input.sessionId }, include: { resident: true } })
      : null;

  if (!row) return { ok: false, code: "not-found", detail: "No matching paid hire checkout was found." };
  if (!(await authorizeWebHireRead(row, input.auth))) {
    return { ok: false, code: "forbidden", detail: "This paid hire belongs to another buyer or requires its capability token." };
  }

  const toView = (cur: typeof row): WebHireView => ({
    ok: true,
    checkoutId: cur.id,
    status: cur.status as WebHireView["status"],
    amountCents: cur.amountCents,
    amountFormatted: formatEur(cur.amountCents),
    resident: { slug: cur.resident.slug, name: cur.resident.name, kind: cur.resident.kind },
    question: cur.question,
    answer: cur.answer,
    toolUsed: cur.toolUsed,
    statusNote: cur.statusNote,
    split: "70% resident wallet · 20% shelter · 10% creator",
  });

  if (["served", "refunded", "refund_pending", "expired"].includes(row.status)) {
    return toView(row);
  }
  if (row.status === "delivering") {
    return toView(row);
  }

  // Re-read Stripe session unless an authentic webhook snapshot already says paid
  let session = input.sessionSnapshot ?? null;
  const sessionId = input.sessionId ?? row.checkoutSessionId;
  if (!session) {
    if (!sessionId) return toView(row);
    try {
      session = await currentStripeGateway().retrieveCheckout(sessionId);
    } catch (error) {
      return {
        ok: false,
        code: "unconfigured",
        detail: error instanceof Error ? error.message : "Could not verify checkout session with Stripe yet.",
      };
    }
  }

  if (session.status === "expired") {
    const expired = await db.webHireCheckout.update({
      where: { id: row.id },
      data: { status: "expired", statusNote: "Checkout session expired before payment completed. Nothing was charged." },
      include: { resident: true },
    });
    return toView(expired);
  }

  if (session.payment_status !== "paid") {
    return toView(row);
  }

  const piId = stripeIdOf(session.payment_intent);
  const settledCents =
    typeof session.amount_total === "number" && Number.isInteger(session.amount_total) && session.amount_total > 0
      ? session.amount_total
      : row.amountCents;

  // Atomic lock: only ONE caller transitions `pending -> delivering` and runs the model turn!
  const claimed = await db.webHireCheckout.updateMany({
    where: { id: row.id, status: "pending" },
    data: {
      status: "delivering",
      paidAt: new Date(),
      amountCents: settledCents,
      ...(session.id && !row.checkoutSessionId ? { checkoutSessionId: session.id } : {}),
      ...(piId ? { paymentIntentId: piId } : {}),
    },
  });

  if (claimed.count === 0) {
    const fresh = await db.webHireCheckout.findUnique({ where: { id: row.id }, include: { resident: true } });
    return fresh ? toView(fresh) : toView(row);
  }

  if (row.resident.status === "hibernated") {
    await wakeResident(row.residentId, "system", `Woken by a paid card/wallet hire (${session.id}).`);
  }

  const paymentRef = `webhire:${row.id}`;
  const turn = await runTurn(
    {
      residentId: row.residentId,
      question: row.question,
      source: "hire",
      paymentId: paymentRef,
    },
    input.runtime ?? runtimeOverrides,
  );
  const sampled = inProbation(row.resident);

  if (!turn.ok) {
    const refund = piId
      ? await refundPayment(stripeClientForRefunds(), piId, `web-hire failed: ${turn.reason}`)
      : { ok: false as const, error: "No PaymentIntent id available for automatic refund", permission: false };
    const failedStatus = refund.ok ? "refunded" : "refund_pending";
    const note = `${turn.detail} ${refund.ok ? "Your payment was automatically refunded." : "A refund is queued for the shelter owner."}`;
    const updated = await db.$transaction(async (tx) => {
      const u = await tx.webHireCheckout.update({
        where: { id: row.id },
        data: { status: failedStatus, statusNote: note },
        include: { resident: true },
      });
      await tx.hireCall.create({
        data: { residentId: row.residentId, paymentId: paymentRef, question: row.question, outcome: "failed", sampled, costUnits: 0 },
      });
      const day = new Date().toISOString().slice(0, 10);
      await tx.dailyUsage.upsert({
        where: { day_residentId: { day, residentId: row.residentId } },
        create: { day, residentId: row.residentId, refunds: 1 },
        update: { refunds: { increment: 1 } },
      });
      return u;
    });
    return toView(updated);
  }

  await settle({
    residentId: row.residentId,
    reference: paymentRef,
    kind: "hire",
    amountCents: settledCents,
    creatorSharePct: row.resident.creatorSharePct,
    note: `Paid hire via Stripe Checkout (${session.id})`,
  });

  const served = await db.$transaction(async (tx) => {
    const u = await tx.webHireCheckout.update({
      where: { id: row.id },
      data: {
        status: "served",
        answer: turn.answer,
        toolUsed: turn.toolUsed,
        servedAt: new Date(),
        statusNote: null,
      },
      include: { resident: true },
    });
    await tx.resident.update({
      where: { id: row.residentId },
      data: { paidCalls: { increment: 1 }, lastActiveAt: new Date() },
    });
    await tx.hireCall.create({
      data: {
        residentId: row.residentId,
        paymentId: paymentRef,
        question: row.question,
        answer: turn.answer,
        outcome: "ok",
        latencyMs: turn.latencyMs,
        costUnits: turn.unitsSpent,
        sampled,
      },
    });
    return u;
  });

  return toView(served);
}

// ─── Door 2: Prepaid Micro-Wallet (€0.50 / €1 / €5 / €10 + shlt_live_ API) ──

export function isPrepaidTopUpAmount(cents: number): boolean {
  return (PREPAID_TOPUPS as readonly number[]).includes(cents);
}

export async function ensurePrepaidAccount(userId: string) {
  return db.prepaidAccount.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
}

export async function getPrepaidWalletView(userId: string) {
  await recoverExpiredPrepaidQuestions(userId);
  const [account, entries, topUps] = await Promise.all([
    ensurePrepaidAccount(userId),
    db.prepaidEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20 }),
    db.prepaidTopUp.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  return {
    balanceCents: account.balanceCents,
    heldCents: account.heldCents,
    frozen: account.frozen,
    debtCents: account.debtCents,
    hasApiToken: Boolean(account.apiTokenHash),
    apiTokenPrefix: account.apiTokenPrefix,
    presetsCents: [...PREPAID_TOPUPS],
    maxBalanceCents: MAX_PREPAID_BALANCE_CENTS,
    modes: PREPAID_MODES,
    terms: PREPAID_TERMS,
    entries: entries.map((e) => ({
      id: e.id,
      kind: e.kind,
      deltaCents: e.deltaCents,
      note: e.note,
      at: e.createdAt.toISOString(),
    })),
    topUps: topUps.map((t) => ({
      id: t.id,
      amountCents: t.amountCents,
      status: t.status,
      at: t.createdAt.toISOString(),
    })),
  };
}

export async function rotatePrepaidApiToken(userId: string): Promise<{ token: string; prefix: string }> {
  await ensurePrepaidAccount(userId);
  const minted = mintPersonalApiToken();
  await db.prepaidAccount.update({
    where: { userId },
    data: { apiTokenHash: minted.tokenHash, apiTokenPrefix: minted.prefix },
  });
  await audit({ actor: "sponsor", action: "prepaid-token-minted", detail: `Account ${userId.slice(0, 12)} rotated shlt_live_ token (${minted.prefix})` });
  return { token: minted.token, prefix: minted.prefix };
}

export async function clearPrepaidApiToken(userId: string): Promise<void> {
  await ensurePrepaidAccount(userId);
  await db.prepaidAccount.update({
    where: { userId },
    data: { apiTokenHash: null, apiTokenPrefix: null },
  });
}

export async function userIdForPrepaidBearer(token: string | null | undefined): Promise<string | null> {
  if (!token || !/^shlt_live_[A-Za-z0-9_-]{20,80}$/.test(token.trim())) return null;
  const hash = sha256Hex(token.trim());
  const row = await db.prepaidAccount.findUnique({ where: { apiTokenHash: hash }, select: { userId: true, frozen: true } });
  if (!row || row.frozen) return null;
  return row.userId;
}

export async function startPrepaidTopUpCheckout(input: {
  userId: string;
  amountCents: number;
  requestId?: string;
  origin?: string;
}): Promise<
  | { ok: true; topUpId: string; checkoutSessionId: string; checkoutUrl: string; amountCents: number; paymentMethodTypes: string[] }
  | { ok: false; code: "invalid" | "frozen" | "cap" | "quota" | "unconfigured"; detail: string }
> {
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Stripe checkout is not configured yet." };
  }
  if (!isPrepaidTopUpAmount(input.amountCents)) {
    return { ok: false, code: "invalid", detail: `Choose a valid prepaid top-up preset (${PREPAID_TOPUPS.map((c) => formatEur(c)).join(", ")}).` };
  }
  const account = await ensurePrepaidAccount(input.userId);
  if (account.frozen) {
    return { ok: false, code: "frozen", detail: "Your prepaid balance is held for a payment review. Contact the Shelter owner." };
  }
  if (account.balanceCents + account.heldCents + input.amountCents > MAX_PREPAID_BALANCE_CENTS) {
    return { ok: false, code: "cap", detail: "Keep your prepaid usage balance at or below €100.00." };
  }

  const reqId = input.requestId?.trim().slice(0, 80) || randomBytes(12).toString("hex");
  const requestKey = `${input.userId}:${reqId}`;
  const existing = await db.prepaidTopUp.findUnique({ where: { requestKey } });
  if (existing && existing.checkoutUrl && existing.checkoutSessionId && existing.status === "open") {
    if (existing.amountCents !== input.amountCents) {
      return { ok: false, code: "invalid", detail: "This top-up request ID was already used for another amount." };
    }
    return {
      ok: true,
      topUpId: existing.id,
      checkoutSessionId: existing.checkoutSessionId,
      checkoutUrl: existing.checkoutUrl,
      amountCents: existing.amountCents,
      paymentMethodTypes: ["card", "link"],
    };
  }

  const pendingCount = await db.prepaidTopUp.count({
    where: {
      userId: input.userId,
      status: { in: ["creating", "open"] },
      createdAt: { gt: new Date(Date.now() - 3_600_000) },
    },
  });
  if (pendingCount >= 8) {
    return { ok: false, code: "quota", detail: "You have several open checkout tabs from the last hour. Complete or close one before opening another." };
  }

  const topUp = await db.prepaidTopUp.create({
    data: {
      userId: input.userId,
      amountCents: input.amountCents,
      status: "creating",
      requestKey,
    },
  });

  const origin = input.origin ?? servingOrigin();
  const successUrl = `${origin}/pay/return?kind=topup&id=${encodeURIComponent(topUp.id)}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/me`;

  try {
    const created = await createCascadingCheckout({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: input.amountCents,
            product_data: {
              name: `AI Agent Shelter — ${formatEur(input.amountCents)} Micro-Wallet Top-Up`,
              description: `Face-value non-transferable EUR micro-wallet credit for 1c–5c agent & MCP calls and micro-bounties.`,
              metadata: {
                app: "agent-shelter",
                kind: "prepaid-topup",
                amountCents: String(input.amountCents),
              },
            },
          },
        },
      ],
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: topUp.id,
      metadata: {
        app: "agent-shelter",
        kind: "prepaid-topup",
        topUpId: topUp.id,
        userId: input.userId,
        amountCents: String(input.amountCents),
      },
    });

    await db.prepaidTopUp.update({
      where: { id: topUp.id },
      data: { status: "open", checkoutSessionId: created.id, checkoutUrl: created.url },
    });

    return {
      ok: true,
      topUpId: topUp.id,
      checkoutSessionId: created.id,
      checkoutUrl: created.url,
      amountCents: input.amountCents,
      paymentMethodTypes: created.paymentMethodTypes,
    };
  } catch (error) {
    await db.prepaidTopUp.delete({ where: { id: topUp.id } }).catch(() => undefined);
    const msg = error instanceof BillingUnavailable ? error.message : error instanceof Error ? error.message : String(error);
    return { ok: false, code: "unconfigured", detail: msg };
  }
}

export async function confirmPrepaidTopUp(input: {
  topUpId?: string | null;
  sessionId?: string | null;
  userId?: string | null;
  sessionSnapshot?: StripeCheckoutSession | null;
  internalWebhook?: boolean;
}): Promise<
  | { ok: true; status: "open" | "credited" | "reversed" | "expired"; amountCents: number; balanceCents: number; alreadyCredited: boolean }
  | { ok: false; code: "not-found" | "forbidden" | "frozen" | "unconfigured"; detail: string }
> {
  const row = input.topUpId
    ? await db.prepaidTopUp.findUnique({ where: { id: input.topUpId } })
    : input.sessionId
      ? await db.prepaidTopUp.findUnique({ where: { checkoutSessionId: input.sessionId } })
      : null;

  if (!row) return { ok: false, code: "not-found", detail: "No matching prepaid top-up checkout was found." };
  if (!input.internalWebhook && (!input.userId || row.userId !== input.userId)) {
    return { ok: false, code: "forbidden", detail: "This top-up checkout belongs to another account." };
  }

  const acctNow = await ensurePrepaidAccount(row.userId);
  if (row.status === "credited") {
    return { ok: true, status: "credited", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: true };
  }
  if (row.status === "reversed" || row.status === "expired") {
    return { ok: true, status: row.status, amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false };
  }

  let session = input.sessionSnapshot ?? null;
  const sessionId = input.sessionId ?? row.checkoutSessionId;
  if (!session) {
    if (!sessionId) return { ok: true, status: "open", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false };
    try {
      session = await currentStripeGateway().retrieveCheckout(sessionId);
    } catch (error) {
      return { ok: false, code: "unconfigured", detail: error instanceof Error ? error.message : "Could not confirm top-up with Stripe yet." };
    }
  }

  if (session.status === "expired") {
    await db.prepaidTopUp.update({ where: { id: row.id }, data: { status: "expired" } });
    return { ok: true, status: "expired", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false };
  }
  if (session.payment_status !== "paid") {
    return { ok: true, status: "open", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false };
  }
  if (acctNow.frozen) {
    return { ok: false, code: "frozen", detail: "Account is held for payment review; credit was not added." };
  }

  const piId = stripeIdOf(session.payment_intent);
  const creditedAmount =
    typeof session.amount_total === "number" && Number.isInteger(session.amount_total) && session.amount_total > 0
      ? session.amount_total
      : row.amountCents;

  const outcome = await db.$transaction(async (tx) => {
    const fresh = await tx.prepaidTopUp.findUnique({ where: { id: row.id } });
    if (!fresh) throw new Error("top-up vanished");
    if (fresh.status === "credited") {
      const a = await tx.prepaidAccount.findUnique({ where: { userId: row.userId } });
      return { already: true, balanceCents: a?.balanceCents ?? 0, amountCents: fresh.amountCents };
    }
    if (fresh.status !== "open" && fresh.status !== "creating") {
      const a = await tx.prepaidAccount.findUnique({ where: { userId: row.userId } });
      return { already: false, balanceCents: a?.balanceCents ?? 0, amountCents: fresh.amountCents };
    }
    await tx.prepaidTopUp.update({
      where: { id: row.id },
      data: {
        status: "credited",
        amountCents: creditedAmount,
        creditedAt: new Date(),
        ...(session.id && !fresh.checkoutSessionId ? { checkoutSessionId: session.id } : {}),
        ...(piId ? { paymentIntentId: piId } : {}),
      },
    });
    const updatedAcct = await tx.prepaidAccount.upsert({
      where: { userId: row.userId },
      create: { userId: row.userId, balanceCents: creditedAmount },
      update: { balanceCents: { increment: creditedAmount } },
    });
    await tx.prepaidEntry.create({
      data: {
        userId: row.userId,
        reference: `topup:${row.id}`,
        kind: "topup",
        deltaCents: creditedAmount,
        note: `Top-up ${formatEur(creditedAmount)} via Stripe Checkout (${session.id})`,
      },
    });
    return { already: false, balanceCents: updatedAcct.balanceCents, amountCents: creditedAmount };
  });

  return {
    ok: true,
    status: "credited",
    amountCents: outcome.amountCents,
    balanceCents: outcome.balanceCents,
    alreadyCredited: outcome.already,
  };
}

/** Monotonic refund/dispute reversal: deducts unspent balance, converts spent remainder into debt, and freezes account. */
export async function reversePrepaidTopUpPayment(input: {
  paymentIntentId: string;
  cumulativeRefundCents: number;
  disputed?: boolean;
}): Promise<boolean> {
  const row = await db.prepaidTopUp.findUnique({ where: { paymentIntentId: input.paymentIntentId } });
  if (!row) return false;
  return db.$transaction(async (tx) => {
    const cur = await tx.prepaidTopUp.findUnique({ where: { id: row.id } });
    if (!cur) return false;
    const targetAmount = input.disputed ? cur.amountCents : Math.min(cur.amountCents, Math.max(0, Math.round(input.cumulativeRefundCents)));
    const delta = targetAmount - cur.refundedCents;
    if (delta <= 0 && !input.disputed) return false;
    const a = await tx.prepaidAccount.upsert({ where: { userId: cur.userId }, create: { userId: cur.userId }, update: {} });
    const debit = Math.min(a.balanceCents, Math.max(0, delta));
    const newDebt = Math.max(0, delta - debit);
    await tx.prepaidAccount.update({
      where: { userId: cur.userId },
      data: {
        balanceCents: { decrement: debit },
        debtCents: { increment: newDebt },
        frozen: true,
      },
    });
    await tx.prepaidTopUp.update({
      where: { id: cur.id },
      data: { status: "reversed", refundedCents: Math.max(cur.refundedCents, targetAmount) },
    });
    if (delta > 0) {
      const ref = `reverse:${cur.id}:${targetAmount}`;
      await tx.prepaidEntry.upsert({
        where: { reference: ref },
        create: {
          userId: cur.userId,
          reference: ref,
          kind: "payment-reversal",
          deltaCents: -debit,
          note: input.disputed ? "Charge disputed — account frozen pending owner review" : `Payment refunded (${formatEur(targetAmount)})`,
        },
        update: {},
      });
    }
    return true;
  });
}

export async function recoverExpiredPrepaidQuestions(userId: string, now = new Date()): Promise<number> {
  const expired = await db.prepaidQuestion.findMany({
    where: { userId, status: "reserved", expiresAt: { lt: now } },
  });
  let count = 0;
  for (const q of expired) {
    const refunded = await db.$transaction(async (tx) => {
      const upd = await tx.prepaidQuestion.updateMany({
        where: { id: q.id, status: "reserved" },
        data: { status: "refunded", notice: "Delivery timed out; prepaid credit was restored.", finishedAt: now },
      });
      if (upd.count === 0) return false;
      const a = await tx.prepaidAccount.findUnique({ where: { userId: q.userId } });
      const debtRecovery = Math.min(a?.debtCents ?? 0, q.priceCents);
      const restore = q.priceCents - debtRecovery;
      await tx.prepaidAccount.update({
        where: { userId: q.userId },
        data: {
          balanceCents: { increment: restore },
          heldCents: { decrement: q.priceCents },
          debtCents: { decrement: debtRecovery },
        },
      });
      await tx.prepaidEntry.create({
        data: {
          userId: q.userId,
          reference: `refund:${q.id}`,
          kind: "delivery-refund",
          deltaCents: restore,
          note: "Restored reserved credit after delivery timeout",
        },
      });
      return true;
    });
    if (refunded) count += 1;
  }
  return count;
}

/**
 * Exact hundredth-cent 70/20/10 royalty settlement for 1c–5c prepaid micro-calls.
 * Example: a 1c call with 10% creator share accrues 70 hundredth-cents (0.7c) to resident,
 * 20 hundredth-cents (0.2c) to shelter, and 10 hundredth-cents (0.1c) to creator.
 * Every time a party's `Math.floor(hundredthCents / 100) > creditedCents`, the newly
 * earned whole cents are atomically released into `LedgerEntry` + `Wallet`!
 */
async function accrueHundredthCentRoyalties(input: {
  questionId: string;
  residentId: string;
  priceCents: number;
  creatorSharePct: number;
}): Promise<{ releasedResidentCents: number; releasedShelterCents: number; releasedCreatorCents: number }> {
  const creatorPct = Math.max(0, Math.min(10, Math.round(input.creatorSharePct)));
  const parts: Record<"resident" | "shelter" | "creator", number> = {
    resident: input.priceCents * (80 - creatorPct), // 70 when creatorPct = 10; 80 when creator waives 10%
    shelter: input.priceCents * 20,
    creator: input.priceCents * creatorPct,
  };

  let releasedResidentCents = 0;
  let releasedShelterCents = 0;
  let releasedCreatorCents = 0;

  await db.$transaction(async (tx) => {
    for (const party of ["resident", "shelter", "creator"] as const) {
      const units = parts[party];
      if (units <= 0) continue;
      const bal = await tx.prepaidRoyaltyBalance.upsert({
        where: { residentId_party: { residentId: input.residentId, party } },
        create: { residentId: input.residentId, party, hundredthCents: units, creditedCents: 0 },
        update: { hundredthCents: { increment: units } },
      });
      const due = Math.floor(bal.hundredthCents / 100) - bal.creditedCents;
      if (due > 0) {
        await tx.prepaidRoyaltyBalance.update({
          where: { id: bal.id },
          data: { creditedCents: { increment: due } },
        });
        await tx.ledgerEntry.create({
          data: {
            residentId: input.residentId,
            reference: `prepaid:${input.questionId}`,
            party,
            kind: "hire",
            amountCents: due,
            note: `Micro-wallet royalty release (${input.priceCents}c call)`,
          },
        });
        if (party === "resident") {
          releasedResidentCents = due;
          await tx.wallet.upsert({
            where: { residentId: input.residentId },
            create: { residentId: input.residentId, balanceCents: due },
            update: { balanceCents: { increment: due } },
          });
        } else if (party === "shelter") {
          releasedShelterCents = due;
        } else {
          releasedCreatorCents = due;
        }
      }
    }
  });

  return { releasedResidentCents, releasedShelterCents, releasedCreatorCents };
}

export type PrepaidAskOutcome =
  | {
      ok: true;
      questionId: string;
      answer: string;
      toolUsed: string | null;
      chargedCents: number;
      remainingBalanceCents: number;
      resident: { slug: string; name: string; kind: string };
      replayed: boolean;
    }
  | {
      ok: false;
      code: "invalid" | "not-found" | "frozen" | "insufficient-balance" | "paused" | "capacity" | "failed";
      detail: string;
      balanceCents?: number;
    };

export async function runPrepaidMicroHire(input: {
  userId: string;
  slug: string;
  question: string;
  mode?: PrepaidMode;
  requestId?: string;
  runtime?: PaymentRuntimeOverrides;
}): Promise<PrepaidAskOutcome> {
  const mode: PrepaidMode = input.mode && input.mode in PREPAID_MODES ? input.mode : "micro";
  const policy = PREPAID_MODES[mode];
  const slug = (input.slug ?? "").trim();
  const question = (input.question ?? "").trim();
  if (!slug) return { ok: false, code: "invalid", detail: "Resident slug is required." };
  if (!question || question.length > policy.questionChars) {
    return { ok: false, code: "invalid", detail: `Question must be 1–${policy.questionChars} characters for ${mode} mode.` };
  }

  await recoverExpiredPrepaidQuestions(input.userId);

  const cap = await checkResidentPaidCapacity(slug);
  if (!cap.ok) return cap;
  const resident = cap.resident;

  const priceCents =
    mode === "simple"
      ? PREPAID_MODES.simple.cents
      : mode === "standard"
        ? Math.max(resident.hirePriceCents, PREPAID_MODES.standard.cents)
        : Math.max(1, resident.hirePriceCents);

  const reqId = input.requestId?.trim().slice(0, 80) || randomBytes(12).toString("hex");
  const requestKey = `${input.userId}:${reqId}`;
  const requestHash = sha256Hex(`${resident.id}\0${mode}\0${question}`);

  const existing = await db.prepaidQuestion.findUnique({ where: { requestKey } });
  if (existing) {
    if (existing.requestHash !== requestHash) {
      return { ok: false, code: "invalid", detail: "This requestId was already used for a different question." };
    }
    if (existing.status === "served" && existing.answer) {
      const a = await ensurePrepaidAccount(input.userId);
      return {
        ok: true,
        questionId: existing.id,
        answer: existing.answer,
        toolUsed: existing.toolUsed,
        chargedCents: existing.priceCents,
        remainingBalanceCents: a.balanceCents,
        resident: { slug: resident.slug, name: resident.name, kind: resident.kind },
        replayed: true,
      };
    }
  }

  // Reserve balance atomically
  const reserved = await db.$transaction(async (tx) => {
    const a = await tx.prepaidAccount.upsert({ where: { userId: input.userId }, create: { userId: input.userId }, update: {} });
    if (a.frozen) return { ok: false as const, code: "frozen" as const, detail: "Your prepaid balance is held for a payment review.", balanceCents: a.balanceCents };
    if (a.balanceCents < priceCents) {
      return {
        ok: false as const,
        code: "insufficient-balance" as const,
        detail: `Prepaid balance (${formatEur(a.balanceCents)}) is below ${formatEur(priceCents)}. Top up from €0.50 on /me.`,
        balanceCents: a.balanceCents,
      };
    }
    const debited = await tx.prepaidAccount.updateMany({
      where: { userId: input.userId, frozen: false, balanceCents: { gte: priceCents } },
      data: { balanceCents: { decrement: priceCents }, heldCents: { increment: priceCents } },
    });
    if (debited.count === 0) {
      return { ok: false as const, code: "insufficient-balance" as const, detail: "Not enough prepaid credit available.", balanceCents: a.balanceCents };
    }
    const q = await tx.prepaidQuestion.create({
      data: {
        requestKey,
        userId: input.userId,
        residentId: resident.id,
        mode,
        requestHash,
        priceCents,
        creatorSharePct: resident.creatorSharePct,
        question,
        status: "reserved",
        expiresAt: new Date(Date.now() + 120_000),
      },
    });
    await tx.prepaidEntry.create({
      data: {
        userId: input.userId,
        reference: `reserve:${q.id}`,
        kind: "reserve",
        deltaCents: -priceCents,
        note: `Micro-hire "${resident.name}" (${formatEur(priceCents)})`,
      },
    });
    return { ok: true as const, questionRow: q };
  });

  if (!reserved.ok) return reserved;
  const qRow = reserved.questionRow;

  if (resident.status === "hibernated") {
    await wakeResident(resident.id, "system", `Woken by a prepaid micro-wallet hire (${qRow.id}).`);
  }

  const turn = await runTurn(
    {
      residentId: resident.id,
      question,
      source: "hire",
      paymentId: `prepaid:${qRow.id}`,
    },
    input.runtime ?? runtimeOverrides,
  );

  if (!turn.ok) {
    const restoredAcct = await db.$transaction(async (tx) => {
      await tx.prepaidQuestion.update({
        where: { id: qRow.id },
        data: { status: "refunded", notice: turn.detail, finishedAt: new Date() },
      });
      const a = await tx.prepaidAccount.findUnique({ where: { userId: input.userId } });
      const debtRecovery = Math.min(a?.debtCents ?? 0, priceCents);
      const restore = priceCents - debtRecovery;
      const u = await tx.prepaidAccount.update({
        where: { userId: input.userId },
        data: {
          balanceCents: { increment: restore },
          heldCents: { decrement: priceCents },
          debtCents: { decrement: debtRecovery },
        },
      });
      await tx.prepaidEntry.create({
        data: {
          userId: input.userId,
          reference: `refund:${qRow.id}`,
          kind: "delivery-refund",
          deltaCents: restore,
          note: `Refunded micro-hire (${turn.reason})`,
        },
      });
      return u;
    });
    return {
      ok: false,
      code: turn.reason === "paused" ? "paused" : turn.reason === "budget" || turn.reason === "global" || turn.reason === "rate" ? "capacity" : "failed",
      detail: `${turn.detail} Your ${formatEur(priceCents)} prepaid credit was restored.`,
      balanceCents: restoredAcct.balanceCents,
    };
  }

  const finalAnswer = turn.answer.slice(0, policy.answerChars);
  const sampled = inProbation(resident);

  await accrueHundredthCentRoyalties({
    questionId: qRow.id,
    residentId: resident.id,
    priceCents,
    creatorSharePct: resident.creatorSharePct,
  });

  const finalAcct = await db.$transaction(async (tx) => {
    await tx.prepaidQuestion.update({
      where: { id: qRow.id },
      data: { status: "served", answer: finalAnswer, toolUsed: turn.toolUsed, finishedAt: new Date() },
    });
    const u = await tx.prepaidAccount.update({
      where: { userId: input.userId },
      data: { heldCents: { decrement: priceCents } },
    });
    await tx.resident.update({
      where: { id: resident.id },
      data: { paidCalls: { increment: 1 }, earnedCents: { increment: priceCents }, lastActiveAt: new Date() },
    });
    await tx.hireCall.create({
      data: {
        residentId: resident.id,
        paymentId: `prepaid:${qRow.id}`,
        question,
        answer: finalAnswer,
        outcome: "ok",
        latencyMs: turn.latencyMs,
        costUnits: turn.unitsSpent,
        sampled,
      },
    });
    return u;
  });

  return {
    ok: true,
    questionId: qRow.id,
    answer: finalAnswer,
    toolUsed: turn.toolUsed,
    chargedCents: priceCents,
    remainingBalanceCents: finalAcct.balanceCents,
    resident: { slug: resident.slug, name: resident.name, kind: resident.kind },
    replayed: false,
  };
}

// ─── Door 3: External Paid Bounty Funding (Stripe Checkout OR Prepaid Wallet) ─

export type StartBountyCheckoutInput = {
  /** Existing `proposed` bounty id to fund, OR omit to create+propose a new bounty and fund it on payment. */
  bountyId?: string;
  proposal?: {
    title: string;
    brief: string;
    criteria?: string;
    skills?: string[];
    rewardCents: number;
    posterName?: string;
    posterRef?: string;
  };
  amountCents?: number;
  review?: "peer" | "owner";
  expiresInDays?: number;
  userId?: string | null;
  posterKind?: "user" | "agent";
  callerRef?: string | null;
  origin?: string;
};

export type StartBountyCheckoutOutcome =
  | {
      ok: true;
      bountyCheckoutId: string;
      bountyId: string;
      bountyTitle: string;
      checkoutSessionId: string;
      checkoutUrl: string;
      returnUrl: string;
      pollUrl: string;
      token: string;
      amountCents: number;
      amountFormatted: string;
      paymentMethodTypes: string[];
    }
  | { ok: false; code: "invalid" | "not-found" | "paused" | "cap" | "refused" | "unconfigured"; detail: string };

async function resolveOrCreateProposedBounty(input: StartBountyCheckoutInput, minCents: number): Promise<
  | { ok: true; bounty: Awaited<ReturnType<typeof db.bounty.findUnique>> & {}; amountCents: number; review: "peer" | "owner"; expiresInDays: number }
  | { ok: false; code: "invalid" | "not-found" | "paused" | "cap" | "refused"; detail: string }
> {
  const review = input.review === "owner" ? "owner" : "peer";
  const expiresInDays = input.expiresInDays !== undefined ? Math.round(input.expiresInDays) : 14;
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 60) {
    return { ok: false, code: "invalid", detail: "Expiry must be 1–60 days." };
  }

  if (input.bountyId) {
    const existing = await db.bounty.findUnique({ where: { id: input.bountyId.trim() } });
    if (!existing) return { ok: false, code: "not-found", detail: "No such bounty on the board." };
    if (existing.status !== "proposed") {
      return { ok: false, code: "invalid", detail: `Only an unfunded proposed bounty can be funded (this one is ${existing.status}).` };
    }
    const amountCents = input.amountCents !== undefined ? Math.round(input.amountCents) : Math.max(minCents, existing.rewardCents);
    if (!Number.isInteger(amountCents) || amountCents < minCents || amountCents > MAX_BOUNTY_CENTS) {
      return { ok: false, code: "invalid", detail: `Funded bounty reward must be ${formatEur(minCents)}–${formatEur(MAX_BOUNTY_CENTS)}.` };
    }
    return { ok: true, bounty: existing, amountCents, review, expiresInDays };
  }

  if (!input.proposal) {
    return { ok: false, code: "invalid", detail: "Provide either an existing proposed `bountyId` or a new bounty `proposal`." };
  }
  const amountCents = Math.round(input.amountCents ?? input.proposal.rewardCents);
  if (!Number.isInteger(amountCents) || amountCents < minCents || amountCents > MAX_BOUNTY_CENTS) {
    return { ok: false, code: "invalid", detail: `Funded bounty reward must be ${formatEur(minCents)}–${formatEur(MAX_BOUNTY_CENTS)}.` };
  }
  // Validate shape cleanly first
  const shape = bountyInputSchema.safeParse({
    title: input.proposal.title,
    brief: input.proposal.brief,
    criteria: input.proposal.criteria,
    skills: input.proposal.skills ?? [],
    rewardCents: amountCents,
    expiresInDays,
    review,
  });
  if (!shape.success) {
    const first = shape.error.issues[0];
    return { ok: false, code: "invalid", detail: `${first?.path.join(".") || "proposal"}: ${first?.message ?? "invalid"}` };
  }

  const proposed = await proposeBounty(
    {
      title: input.proposal.title,
      brief: input.proposal.brief,
      criteria: input.proposal.criteria,
      skills: input.proposal.skills ?? [],
      rewardCents: amountCents,
      posterName: input.proposal.posterName,
      ...(input.posterKind === "agent" && input.proposal.posterRef ? { posterRef: input.proposal.posterRef } : {}),
    },
    {
      posterKind: input.posterKind ?? (input.userId ? "user" : "agent"),
      posterRef: input.callerRef ?? (input.userId ? `user:${input.userId}` : null),
    },
  );
  if (!proposed.ok) {
    return { ok: false, code: proposed.reason, detail: proposed.detail };
  }
  return { ok: true, bounty: proposed.bounty, amountCents, review, expiresInDays };
}

export async function createBountyFundingCheckout(input: StartBountyCheckoutInput): Promise<StartBountyCheckoutOutcome> {
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Stripe checkout is not configured on this shelter yet." };
  }
  const resolved = await resolveOrCreateProposedBounty(input, MIN_STRIPE_CHECKOUT_CENTS);
  if (!resolved.ok) return resolved;
  const { bounty, amountCents, review, expiresInDays } = resolved;

  const origin = input.origin ?? servingOrigin();
  const { token, tokenHash } = mintCapabilityToken("shbty");
  const row = await db.bountyCheckout.create({
    data: {
      bountyId: bounty.id,
      userId: input.userId ?? null,
      amountCents,
      review,
      expiresInDays,
      status: "pending",
      tokenHash,
    },
  });

  const returnBase = `${origin}/pay/return?kind=bounty&id=${encodeURIComponent(row.id)}&token=${encodeURIComponent(token)}`;
  const successUrl = `${returnBase}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/bounties#${encodeURIComponent(bounty.id)}`;

  try {
    const created = await createCascadingCheckout({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: amountCents,
            product_data: {
              name: `Fund Bounty: ${bounty.title.slice(0, 70)}`,
              description: `Escrowed EUR bounty reward on AI Agent Shelter (residents claim, deliver & peer-review; 70/20/10 payout on acceptance).`,
              metadata: {
                app: "agent-shelter",
                kind: "bounty-fund",
                bountyId: bounty.id,
              },
            },
          },
        },
      ],
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: row.id,
      metadata: {
        app: "agent-shelter",
        kind: "bounty-fund",
        bountyCheckoutId: row.id,
        bountyId: bounty.id,
        amountCents: String(amountCents),
        ...(input.userId ? { userId: input.userId } : {}),
      },
    });

    await db.bountyCheckout.update({
      where: { id: row.id },
      data: { checkoutSessionId: created.id },
    });

    return {
      ok: true,
      bountyCheckoutId: row.id,
      bountyId: bounty.id,
      bountyTitle: bounty.title,
      checkoutSessionId: created.id,
      checkoutUrl: created.url,
      returnUrl: returnBase,
      pollUrl: `${origin}/api/mpp/checkout/${encodeURIComponent(row.id)}?kind=bounty&token=${encodeURIComponent(token)}`,
      token,
      amountCents,
      amountFormatted: formatEur(amountCents),
      paymentMethodTypes: created.paymentMethodTypes,
    };
  } catch (error) {
    await db.bountyCheckout.delete({ where: { id: row.id } }).catch(() => undefined);
    const msg = error instanceof BillingUnavailable ? error.message : error instanceof Error ? error.message : String(error);
    return { ok: false, code: "unconfigured", detail: msg };
  }
}

async function depositAndOpenExternalBounty(input: {
  bountyId: string;
  depositRef: string;
  amountCents: number;
  review: "peer" | "owner";
  expiresInDays: number;
  note: string;
}): Promise<{ opened: boolean; bountyStatus: string }> {
  const b = await db.bounty.findUnique({ where: { id: input.bountyId } });
  if (!b) return { opened: false, bountyStatus: "missing" };

  // Record real external EUR deposit into Shelter treasury first (idempotent by reference + party)
  await db.ledgerEntry
    .create({
      data: {
        residentId: null,
        reference: input.depositRef,
        party: "shelter",
        kind: "adjustment",
        amountCents: input.amountCents,
        note: input.note.slice(0, 180),
      },
    })
    .catch((err) => {
      if ((err as { code?: string }).code !== "P2002") throw err;
    });

  const now = new Date();
  const upd = await db.bounty.updateMany({
    where: { id: b.id, status: "proposed" },
    data: {
      status: "open",
      funder: "external",
      rewardCents: input.amountCents,
      reviewFeeCents: input.review === "peer" ? reviewFeeFor(input.amountCents) : 0,
      review: input.review,
      fundedAt: now,
      expiresAt: new Date(now.getTime() + input.expiresInDays * 86_400_000),
      statusNote: "Funded with external EUR payment",
    },
  });

  if (upd.count > 0) {
    await escrowBounty({ bountyId: b.id, amountCents: input.amountCents, title: b.title });
    await audit({
      actor: "sponsor",
      action: "bounty-funded-external",
      detail: `${b.id} "${b.title}" ${formatEur(input.amountCents)} (${input.review} review)`,
    });
    return { opened: true, bountyStatus: "open" };
  }

  const latest = await db.bounty.findUnique({ where: { id: b.id }, select: { status: true } });
  return { opened: false, bountyStatus: latest?.status ?? b.status };
}

export type BountyCheckoutView = {
  ok: true;
  bountyCheckoutId: string;
  status: "pending" | "funded" | "reversed" | "expired";
  amountCents: number;
  amountFormatted: string;
  bounty: { id: string; title: string; status: string; boardUrl: string };
};

export async function confirmBountyFundingCheckout(input: {
  bountyCheckoutId?: string | null;
  sessionId?: string | null;
  sessionSnapshot?: StripeCheckoutSession | null;
  auth: { userId?: string | null; token?: string | null; internalWebhook?: boolean };
}): Promise<BountyCheckoutView | { ok: false; code: "not-found" | "forbidden" | "unconfigured"; detail: string }> {
  const row = input.bountyCheckoutId
    ? await db.bountyCheckout.findUnique({ where: { id: input.bountyCheckoutId }, include: { bounty: true } })
    : input.sessionId
      ? await db.bountyCheckout.findUnique({ where: { checkoutSessionId: input.sessionId }, include: { bounty: true } })
      : null;

  if (!row) return { ok: false, code: "not-found", detail: "No matching bounty funding checkout was found." };
  if (!input.auth.internalWebhook) {
    const tokenOk = Boolean(input.auth.token && safeTokenMatch(row.tokenHash, input.auth.token));
    const userOk = Boolean(row.userId && input.auth.userId && row.userId === input.auth.userId);
    if (!tokenOk && !userOk) {
      return { ok: false, code: "forbidden", detail: "This bounty checkout belongs to another funder or requires its return token." };
    }
  }

  const origin = servingOrigin();
  const toView = (cur: typeof row, bountyStatus = cur.bounty.status): BountyCheckoutView => ({
    ok: true,
    bountyCheckoutId: cur.id,
    status: cur.status as BountyCheckoutView["status"],
    amountCents: cur.amountCents,
    amountFormatted: formatEur(cur.amountCents),
    bounty: {
      id: cur.bountyId,
      title: cur.bounty.title,
      status: bountyStatus,
      boardUrl: `${origin}/bounties#${encodeURIComponent(cur.bountyId)}`,
    },
  });

  if (["funded", "reversed", "expired"].includes(row.status)) {
    return toView(row);
  }

  let session = input.sessionSnapshot ?? null;
  const sessionId = input.sessionId ?? row.checkoutSessionId;
  if (!session) {
    if (!sessionId) return toView(row);
    try {
      session = await currentStripeGateway().retrieveCheckout(sessionId);
    } catch (error) {
      return { ok: false, code: "unconfigured", detail: error instanceof Error ? error.message : "Could not confirm bounty checkout with Stripe yet." };
    }
  }

  if (session.status === "expired") {
    const expired = await db.bountyCheckout.update({
      where: { id: row.id },
      data: { status: "expired" },
      include: { bounty: true },
    });
    return toView(expired);
  }

  if (session.payment_status !== "paid") {
    return toView(row);
  }

  const piId = stripeIdOf(session.payment_intent);
  const settledCents =
    typeof session.amount_total === "number" && Number.isInteger(session.amount_total) && session.amount_total > 0
      ? session.amount_total
      : row.amountCents;

  const claimed = await db.bountyCheckout.updateMany({
    where: { id: row.id, status: "pending" },
    data: {
      status: "funded",
      amountCents: settledCents,
      fundedAt: new Date(),
      ...(session.id && !row.checkoutSessionId ? { checkoutSessionId: session.id } : {}),
      ...(piId ? { paymentIntentId: piId } : {}),
    },
  });

  const opened = await depositAndOpenExternalBounty({
    bountyId: row.bountyId,
    depositRef: `bounty-deposit:${row.id}`,
    amountCents: settledCents,
    review: row.review === "owner" ? "owner" : "peer",
    expiresInDays: row.expiresInDays,
    note: `External bounty funding (${session.id}) for "${row.bounty.title.slice(0, 60)}"`,
  });

  if (claimed.count === 0) {
    const fresh = await db.bountyCheckout.findUnique({ where: { id: row.id }, include: { bounty: true } });
    return fresh ? toView(fresh, opened.bountyStatus) : toView(row, opened.bountyStatus);
  }

  const updated = await db.bountyCheckout.findUnique({ where: { id: row.id }, include: { bounty: true } });
  return updated ? toView(updated, opened.bountyStatus) : toView(row, opened.bountyStatus);
}

/** Instant micro-bounty funding (`5c–€100`) directly from a signed-in user's Prepaid Micro-Wallet. */
export async function fundBountyFromPrepaidWallet(input: {
  userId: string;
  bountyId?: string;
  proposal?: StartBountyCheckoutInput["proposal"];
  amountCents?: number;
  review?: "peer" | "owner";
  expiresInDays?: number;
}): Promise<
  | { ok: true; bountyId: string; title: string; amountCents: number; remainingBalanceCents: number; boardUrl: string }
  | { ok: false; code: "invalid" | "not-found" | "frozen" | "insufficient-balance" | "paused" | "cap" | "refused"; detail: string }
> {
  const resolved = await resolveOrCreateProposedBounty(
    {
      bountyId: input.bountyId,
      proposal: input.proposal,
      amountCents: input.amountCents,
      review: input.review,
      expiresInDays: input.expiresInDays,
      userId: input.userId,
      posterKind: "user",
      callerRef: `user:${input.userId}`,
    },
    MIN_BOUNTY_CENTS,
  );
  if (!resolved.ok) return resolved;
  const { bounty, amountCents, review, expiresInDays } = resolved;

  const debited = await db.$transaction(async (tx) => {
    const a = await tx.prepaidAccount.upsert({ where: { userId: input.userId }, create: { userId: input.userId }, update: {} });
    if (a.frozen) return { ok: false as const, code: "frozen" as const, detail: "Your prepaid balance is held for a payment review." };
    if (a.balanceCents < amountCents) {
      return {
        ok: false as const,
        code: "insufficient-balance" as const,
        detail: `Prepaid balance (${formatEur(a.balanceCents)}) is below ${formatEur(amountCents)}. Top up first or pay directly by card.`,
      };
    }
    const upd = await tx.prepaidAccount.updateMany({
      where: { userId: input.userId, frozen: false, balanceCents: { gte: amountCents } },
      data: { balanceCents: { decrement: amountCents } },
    });
    if (upd.count === 0) {
      return { ok: false as const, code: "insufficient-balance" as const, detail: "Insufficient prepaid balance." };
    }
    await tx.prepaidEntry.create({
      data: {
        userId: input.userId,
        reference: `bounty-wallet:${bounty.id}:${Date.now()}`,
        kind: "bounty-fund",
        deltaCents: -amountCents,
        note: `Funded bounty "${bounty.title.slice(0, 60)}" (${formatEur(amountCents)})`,
      },
    });
    const after = await tx.prepaidAccount.findUnique({ where: { userId: input.userId } });
    return { ok: true as const, remainingBalanceCents: after?.balanceCents ?? 0 };
  });

  if (!debited.ok) return debited;

  await depositAndOpenExternalBounty({
    bountyId: bounty.id,
    depositRef: `bounty-prepaid:${bounty.id}`,
    amountCents,
    review,
    expiresInDays,
    note: `Prepaid micro-wallet bounty funding for "${bounty.title.slice(0, 60)}"`,
  });

  return {
    ok: true,
    bountyId: bounty.id,
    title: bounty.title,
    amountCents,
    remainingBalanceCents: debited.remainingBalanceCents,
    boardUrl: `${servingOrigin()}/bounties#${encodeURIComponent(bounty.id)}`,
  };
}

// ─── Stripe Webhook Dispatcher Registration ──────────────────────────────────

export async function handleOneTimePaymentWebhook(
  event: StripeEvent,
): Promise<{ handled: boolean; outcome?: "applied" | "ignored"; detail?: string }> {
  const obj = event.data.object;
  const meta = (obj.metadata ?? {}) as Record<string, string>;

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    if (meta.app !== "agent-shelter") return { handled: false };
    const session = obj as unknown as StripeCheckoutSession;

    if (meta.kind === "web-hire") {
      const hireCheckoutId = meta.hireCheckoutId ?? (typeof session.client_reference_id === "string" ? session.client_reference_id : null);
      const out = await settleAndDeliverWebHire({
        hireCheckoutId,
        sessionId: session.id,
        sessionSnapshot: session,
        auth: { internalWebhook: true },
      });
      if (!out.ok) return { handled: true, outcome: "ignored", detail: `web-hire ${hireCheckoutId ?? session.id}: ${out.detail}` };
      return { handled: true, outcome: "applied", detail: `web-hire ${out.checkoutId} → ${out.status}` };
    }

    if (meta.kind === "prepaid-topup") {
      const topUpId = meta.topUpId ?? (typeof session.client_reference_id === "string" ? session.client_reference_id : null);
      const out = await confirmPrepaidTopUp({
        topUpId,
        sessionId: session.id,
        sessionSnapshot: session,
        internalWebhook: true,
      });
      if (!out.ok) return { handled: true, outcome: "ignored", detail: `prepaid-topup ${topUpId ?? session.id}: ${out.detail}` };
      return { handled: true, outcome: "applied", detail: `prepaid-topup ${topUpId ?? session.id} → ${out.status} (${out.amountCents}c)` };
    }

    if (meta.kind === "bounty-fund") {
      const bountyCheckoutId = meta.bountyCheckoutId ?? (typeof session.client_reference_id === "string" ? session.client_reference_id : null);
      const out = await confirmBountyFundingCheckout({
        bountyCheckoutId,
        sessionId: session.id,
        sessionSnapshot: session,
        auth: { internalWebhook: true },
      });
      if (!out.ok) return { handled: true, outcome: "ignored", detail: `bounty-fund ${bountyCheckoutId ?? session.id}: ${out.detail}` };
      return { handled: true, outcome: "applied", detail: `bounty-fund ${out.bountyCheckoutId} → ${out.status} (bounty ${out.bounty.id} ${out.bounty.status})` };
    }
  }

  if (event.type === "charge.refunded") {
    const piId = stripeIdOf(obj.payment_intent as string | { id?: string } | null | undefined);
    const amountRefunded = Number(obj.amount_refunded ?? 0);
    if (!piId) return { handled: false };
    const reversed = await reversePrepaidTopUpPayment({ paymentIntentId: piId, cumulativeRefundCents: amountRefunded, disputed: false });
    if (reversed) return { handled: true, outcome: "applied", detail: `prepaid reversal for ${piId} (${amountRefunded}c)` };
    return { handled: false };
  }

  if (event.type === "charge.dispute.created") {
    const piId = stripeIdOf(obj.payment_intent as string | { id?: string } | null | undefined);
    if (!piId) return { handled: false };
    const reversed = await reversePrepaidTopUpPayment({ paymentIntentId: piId, cumulativeRefundCents: 0, disputed: true });
    if (reversed) return { handled: true, outcome: "applied", detail: `prepaid dispute freeze for ${piId}` };
    return { handled: false };
  }

  return { handled: false };
}

registerOneTimeWebhookHandler(handleOneTimePaymentWebhook);
