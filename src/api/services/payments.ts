import { sessionBelongsToRow } from "@/api/services/checkout-binding";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { formatEur, refundPayment } from "@neuraldeep/mpp-kit";
import {
  verifiedBountyCheckoutPayment,
  verifiedNewYearOfferPayment,
  verifiedOfferCheckoutPayment,
  verifiedPrepaidTopUpPayment,
  verifiedWebHirePayment,
} from "@/api/adsConversions";
import { reportWebhookOrderConversion } from "@/api/adsWebhookAttribution";
import { db } from "@/api/db";
import { servingOrigin, stripeClientForRefunds } from "@/api/mppClient";
import {
  attachPromoRedemptionInTx,
  confirmNewYearOfferCheckout,
  expireNewYearCheckoutSessionFromWebhook,
  getPromoRedemptionForTarget,
  getWalletBonusSummary,
  isEligibleNeuralDeepCall,
  NEW_YEAR_CAMPAIGN_ID,
  reservePromoAndPaidInTx,
  restorePromoRedemptionInTx,
  reverseNewYearOfferPayment,
  settlePromoRedemptionInTx,
} from "@/api/private/new-year-offer.private";
import {
  BillingUnavailable,
  billingConfigured,
  createCascadingCheckout,
  currentStripeGateway,
  registerOneTimeWebhookHandler,
  stripeIdOf,
  verifyStripeSignature,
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
import { confirmCheckoutRefund, queueCheckoutRefund, requestCheckoutRefund } from "@/api/services/bounty-refunds";
import { settle, settleInTransaction, splitCents, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { confirmOfferStripeCheckout, extractDynamicOfferSlug } from "@/api/services/offers";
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

export function mintPersonalApiToken(prefix: "as_live" | "shlt_live" = "as_live"): { token: string; tokenHash: string; prefix: string } {
  const raw = randomBytes(24).toString("base64url");
  const token = `${prefix}_${raw}`;
  return {
    token,
    tokenHash: sha256Hex(token),
    prefix: `${token.slice(0, 14)}…${token.slice(-4)}`,
  };
}

export function isPrepaidBearerHeader(authHeader: string | null | undefined): boolean {
  if (!authHeader) return false;
  return /^Bearer\s+(?:as_live|shlt_live)_/i.test(authHeader.trim());
}

export function extractPrepaidBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+((?:as_live|shlt_live)_[A-Za-z0-9_-]{20,80})\s*$/i.exec(authHeader.trim());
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

  // Re-read Stripe session unless an authentic webhook snapshot already says paid.
  // Only this row's own checkout can pay for it: a session id from the caller (or a snapshot) that is not the
  // one stored when the checkout was created is someone else's payment, and must not unlock this row.
  if (!sessionBelongsToRow(row.checkoutSessionId, input.sessionId, input.sessionSnapshot)) {
    return { ok: false, code: "not-found", detail: "That checkout session does not belong to this hire." };
  }
  let session = input.sessionSnapshot ?? null;
  const sessionId = row.checkoutSessionId;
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
      // One failed hire is one refund in today's usage: the runtime may have counted it already.
      if (!turn.refundCounted) {
        const day = new Date().toISOString().slice(0, 10);
        await tx.dailyUsage.upsert({
          where: { day_residentId: { day, residentId: row.residentId } },
          create: { day, residentId: row.residentId, refunds: 1 },
          update: { refunds: { increment: 1 } },
        });
      }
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

// ─── Door 2: Prepaid Micro-Wallet (€0.50 / €1 / €5 / €10 / custom >= 50c + as_live_ API) ──

export function isPrepaidTopUpAmount(cents: number): boolean {
  return Number.isInteger(cents) && cents >= MIN_STRIPE_CHECKOUT_CENTS && cents <= MAX_PREPAID_BALANCE_CENTS;
}

export async function ensurePrepaidAccount(userId: string) {
  const existing = await db.prepaidAccount.findUnique({ where: { userId } });
  if (existing) return existing;
  return db.prepaidAccount.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
}

export async function getPrepaidWalletView(userId: string) {
  await recoverExpiredPrepaidQuestions(userId);
  const [account, entries, topUps, bonus] = await Promise.all([
    ensurePrepaidAccount(userId),
    db.prepaidEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20 }),
    db.prepaidTopUp.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 10 }),
    getWalletBonusSummary(userId),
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
    bonus,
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
  const minted = mintPersonalApiToken("as_live");
  await db.prepaidAccount.update({
    where: { userId },
    data: { apiTokenHash: minted.tokenHash, apiTokenPrefix: minted.prefix },
  });
  await audit({ actor: "sponsor", action: "prepaid-token-minted", detail: `Account ${userId.slice(0, 12)} rotated as_live_ token (${minted.prefix})` });
  return { token: minted.token, prefix: minted.prefix };
}

export async function clearPrepaidApiToken(userId: string): Promise<void> {
  await ensurePrepaidAccount(userId);
  await db.prepaidAccount.update({
    where: { userId },
    data: { apiTokenHash: null, apiTokenPrefix: null },
  });
}

export async function lookupPrepaidAccountByToken(
  token: string | null | undefined,
): Promise<{ ok: true; userId: string } | { ok: false; code: "invalid" | "frozen"; detail: string }> {
  if (!token || !/^(?:as_live|shlt_live)_[A-Za-z0-9_-]{20,80}$/.test(token.trim())) {
    return { ok: false, code: "invalid", detail: "Invalid or unknown prepaid wallet token. Send `Authorization: Bearer as_live_...`." };
  }
  const hash = sha256Hex(token.trim());
  const row = await db.prepaidAccount.findUnique({ where: { apiTokenHash: hash }, select: { userId: true, frozen: true } });
  if (!row) {
    return { ok: false, code: "invalid", detail: "Unknown or revoked prepaid wallet token." };
  }
  if (row.frozen) {
    return { ok: false, code: "frozen", detail: "This prepaid wallet is held for a payment review. Contact the Shelter owner." };
  }
  return { ok: true, userId: row.userId };
}

export async function userIdForPrepaidBearer(token: string | null | undefined): Promise<string | null> {
  const found = await lookupPrepaidAccountByToken(token);
  return found.ok ? found.userId : null;
}

function pollHashFromRequestKey(requestKey: string): string | null {
  const idx = requestKey.lastIndexOf(":pt_");
  if (idx === -1) return null;
  const h = requestKey.slice(idx + 4);
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
}

export async function startPrepaidTopUpCheckout(input: {
  userId: string;
  amountCents: number;
  requestId?: string;
  origin?: string;
  mintPollToken?: boolean;
}): Promise<
  | {
      ok: true;
      topUpId: string;
      checkoutSessionId: string;
      checkoutUrl: string;
      returnUrl: string;
      pollUrl?: string;
      pollToken?: string;
      amountCents: number;
      paymentMethodTypes: string[];
    }
  | { ok: false; code: "invalid" | "frozen" | "cap" | "quota" | "unconfigured"; detail: string }
> {
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Stripe checkout is not configured yet." };
  }
  const amountCents = Math.round(input.amountCents);
  if (!isPrepaidTopUpAmount(amountCents)) {
    return {
      ok: false,
      code: "invalid",
      detail: `Top-up amount must be an integer between ${formatEur(MIN_STRIPE_CHECKOUT_CENTS)} (${MIN_STRIPE_CHECKOUT_CENTS}c) and ${formatEur(MAX_PREPAID_BALANCE_CENTS)} (presets: ${PREPAID_TOPUPS.map((c) => formatEur(c)).join(", ")}).`,
    };
  }
  const account = await ensurePrepaidAccount(input.userId);
  if (account.frozen) {
    return { ok: false, code: "frozen", detail: "Your prepaid balance is held for a payment review. Contact the Shelter owner." };
  }
  if (account.balanceCents + account.heldCents + amountCents > MAX_PREPAID_BALANCE_CENTS) {
    return { ok: false, code: "cap", detail: "Keep your prepaid usage balance at or below €100.00." };
  }

  const origin = input.origin ?? servingOrigin();
  const poll = input.mintPollToken ? mintCapabilityToken("shtop") : null;
  const reqId = input.requestId?.trim().slice(0, 64) || randomBytes(12).toString("hex");
  const baseRequestKey = `${input.userId}:${reqId}`;
  const requestKey = poll ? `${baseRequestKey}:pt_${poll.tokenHash}` : baseRequestKey;
  const existing = !poll ? await db.prepaidTopUp.findUnique({ where: { requestKey } }) : null;
  if (existing && existing.checkoutUrl && existing.checkoutSessionId && existing.status === "open") {
    if (existing.amountCents !== amountCents) {
      return { ok: false, code: "invalid", detail: "This top-up request ID was already used for another amount." };
    }
    return {
      ok: true,
      topUpId: existing.id,
      checkoutSessionId: existing.checkoutSessionId,
      checkoutUrl: existing.checkoutUrl,
      returnUrl: `${origin}/pay/return?kind=topup&id=${encodeURIComponent(existing.id)}`,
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
      amountCents,
      status: "creating",
      requestKey,
    },
  });

  const returnBase = `${origin}/pay/return?kind=topup&id=${encodeURIComponent(topUp.id)}${poll ? `&token=${encodeURIComponent(poll.token)}` : ""}`;
  const successUrl = `${returnBase}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/me`;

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
              name: `AI Agent Shelter — ${formatEur(amountCents)} Micro-Wallet Top-Up`,
              description: `Face-value EUR micro-wallet credit for 1c–5c agent & MCP calls, A2A transfers, and micro-bounties.`,
              metadata: {
                app: "agent-shelter",
                kind: "prepaid-topup",
                amountCents: String(amountCents),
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
        amountCents: String(amountCents),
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
      returnUrl: returnBase,
      ...(poll
        ? {
            pollToken: poll.token,
            pollUrl: `${origin}/api/mpp/checkout/${encodeURIComponent(topUp.id)}?kind=topup&token=${encodeURIComponent(poll.token)}`,
          }
        : {}),
      amountCents,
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
  pollToken?: string | null;
  bearerToken?: string | null;
  sessionSnapshot?: StripeCheckoutSession | null;
  internalWebhook?: boolean;
}): Promise<
  | { ok: true; status: "open" | "credited" | "reversed" | "expired"; amountCents: number; balanceCents: number; alreadyCredited: boolean; walletId: string }
  | { ok: false; code: "not-found" | "forbidden" | "frozen" | "unconfigured"; detail: string }
> {
  const row = input.topUpId
    ? await db.prepaidTopUp.findUnique({ where: { id: input.topUpId } })
    : input.sessionId
      ? await db.prepaidTopUp.findUnique({ where: { checkoutSessionId: input.sessionId } })
      : null;

  if (!row) return { ok: false, code: "not-found", detail: "No matching prepaid top-up checkout was found." };
  if (!input.internalWebhook) {
    const storedPollHash = pollHashFromRequestKey(row.requestKey);
    const pollOk = Boolean(storedPollHash && input.pollToken && safeTokenMatch(storedPollHash, input.pollToken));
    const bearerUserId = input.bearerToken ? await userIdForPrepaidBearer(input.bearerToken) : null;
    const bearerOk = Boolean(bearerUserId && bearerUserId === row.userId);
    const userOk = Boolean(input.userId && row.userId === input.userId);
    if (!pollOk && !bearerOk && !userOk) {
      return { ok: false, code: "forbidden", detail: "This top-up checkout belongs to another account or requires its poll/wallet token." };
    }
  }

  const acctNow = await ensurePrepaidAccount(row.userId);
  if (row.status === "credited") {
    return { ok: true, status: "credited", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: true, walletId: row.userId };
  }
  if (row.status === "reversed" || row.status === "expired") {
    return { ok: true, status: row.status, amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false, walletId: row.userId };
  }

  if (!sessionBelongsToRow(row.checkoutSessionId, input.sessionId, input.sessionSnapshot)) {
    return { ok: false, code: "not-found", detail: "That checkout session does not belong to this top-up." };
  }
  let session = input.sessionSnapshot ?? null;
  const sessionId = row.checkoutSessionId;
  if (!session) {
    if (!sessionId) return { ok: true, status: "open", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false, walletId: row.userId };
    try {
      session = await currentStripeGateway().retrieveCheckout(sessionId);
    } catch (error) {
      return { ok: false, code: "unconfigured", detail: error instanceof Error ? error.message : "Could not confirm top-up with Stripe yet." };
    }
  }

  if (session.status === "expired") {
    await db.prepaidTopUp.update({ where: { id: row.id }, data: { status: "expired" } });
    return { ok: true, status: "expired", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false, walletId: row.userId };
  }
  if (session.payment_status !== "paid") {
    return { ok: true, status: "open", amountCents: row.amountCents, balanceCents: acctNow.balanceCents, alreadyCredited: false, walletId: row.userId };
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
    walletId: row.userId,
  };
}

/** Creates or resolves an agent/user wallet and opens a multi-method Stripe Checkout Session to fund an `as_live_...` wallet token. */
export async function startMachineWalletTopUpCheckout(input: {
  amountCents: number;
  bearerToken?: string | null;
  userId?: string | null;
  agentName?: string | null;
  requestId?: string;
  origin?: string;
}): Promise<
  | {
      ok: true;
      topUpId: string;
      walletId: string;
      walletToken: string | null;
      apiTokenPrefix: string | null;
      checkoutSessionId: string;
      checkoutUrl: string;
      returnUrl: string;
      pollUrl: string;
      pollToken: string;
      amountCents: number;
      amountFormatted: string;
      paymentMethodTypes: string[];
    }
  | { ok: false; code: "invalid" | "unauthorized" | "frozen" | "cap" | "quota" | "unconfigured"; detail: string }
> {
  const amountCents = Math.round(input.amountCents);
  if (!isPrepaidTopUpAmount(amountCents)) {
    return {
      ok: false,
      code: "invalid",
      detail: `Top-up amount must be an integer between ${formatEur(MIN_STRIPE_CHECKOUT_CENTS)} (${MIN_STRIPE_CHECKOUT_CENTS}c) and ${formatEur(MAX_PREPAID_BALANCE_CENTS)} (presets: ${PREPAID_TOPUPS.map((c) => formatEur(c)).join(", ")}).`,
    };
  }
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Stripe checkout is not configured on this shelter yet." };
  }

  let targetUserId: string;
  let mintedToken: string | null = null;
  let apiTokenPrefix: string | null = null;
  let createdFreshAgentUser = false;

  if (input.bearerToken) {
    const resolved = await lookupPrepaidAccountByToken(input.bearerToken);
    if (!resolved.ok) {
      return {
        ok: false,
        code: resolved.code === "frozen" ? "frozen" : "unauthorized",
        detail: resolved.detail,
      };
    }
    targetUserId = resolved.userId;
    const acct = await ensurePrepaidAccount(targetUserId);
    apiTokenPrefix = acct.apiTokenPrefix;
  } else if (input.userId) {
    targetUserId = input.userId;
    const acct = await ensurePrepaidAccount(targetUserId);
    if (!acct.apiTokenHash) {
      const minted = await rotatePrepaidApiToken(targetUserId);
      mintedToken = minted.token;
      apiTokenPrefix = minted.prefix;
    } else {
      apiTokenPrefix = acct.apiTokenPrefix;
    }
  } else {
    targetUserId = `agt_${randomBytes(12).toString("hex")}`;
    const minted = mintPersonalApiToken("as_live");
    const displayName = (input.agentName?.trim() || "Autonomous Agent Wallet").slice(0, 80);
    await db.$transaction([
      db.user.create({ data: { id: targetUserId, name: displayName } }),
      db.prepaidAccount.create({
        data: {
          userId: targetUserId,
          balanceCents: 0,
          apiTokenHash: minted.tokenHash,
          apiTokenPrefix: minted.prefix,
        },
      }),
    ]);
    mintedToken = minted.token;
    apiTokenPrefix = minted.prefix;
    createdFreshAgentUser = true;
  }

  const started = await startPrepaidTopUpCheckout({
    userId: targetUserId,
    amountCents,
    requestId: input.requestId,
    origin: input.origin,
    mintPollToken: true,
  });

  if (!started.ok) {
    if (createdFreshAgentUser) {
      await db.prepaidAccount.delete({ where: { userId: targetUserId } }).catch(() => undefined);
      await db.user.delete({ where: { id: targetUserId } }).catch(() => undefined);
    }
    return started;
  }

  return {
    ok: true,
    topUpId: started.topUpId,
    walletId: targetUserId,
    walletToken: mintedToken,
    apiTokenPrefix,
    checkoutSessionId: started.checkoutSessionId,
    checkoutUrl: started.checkoutUrl,
    returnUrl: started.returnUrl,
    pollUrl: started.pollUrl!,
    pollToken: started.pollToken!,
    amountCents,
    amountFormatted: formatEur(amountCents),
    paymentMethodTypes: started.paymentMethodTypes,
  };
}

/** Credits an instant MPP HTTP 402 SPT wallet top-up into an existing `as_live_...` wallet or mints a brand-new `as_live_...` wallet. */
export async function creditMppWalletTopUp(input: {
  paymentId: string;
  amountCents: number;
  bearerToken?: string | null;
  agentName?: string | null;
}): Promise<
  | {
      ok: true;
      walletId: string;
      walletToken: string | null;
      apiTokenPrefix: string | null;
      creditedCents: number;
      balanceCents: number;
      alreadyCredited: boolean;
    }
  | { ok: false; code: "unauthorized" | "frozen" | "cap" | "invalid"; detail: string }
> {
  const amountCents = Math.round(input.amountCents);
  if (!isPrepaidTopUpAmount(amountCents)) {
    return { ok: false, code: "invalid", detail: `MPP top-up amount must be ${MIN_STRIPE_CHECKOUT_CENTS}–${MAX_PREPAID_BALANCE_CENTS} cents.` };
  }

  const existingTopUp = await db.prepaidTopUp.findUnique({ where: { paymentIntentId: input.paymentId } });
  if (existingTopUp) {
    const acct = await ensurePrepaidAccount(existingTopUp.userId);
    return {
      ok: true,
      walletId: existingTopUp.userId,
      walletToken: null,
      apiTokenPrefix: acct.apiTokenPrefix,
      creditedCents: existingTopUp.amountCents,
      balanceCents: acct.balanceCents,
      alreadyCredited: true,
    };
  }

  let targetUserId: string | null = null;
  if (input.bearerToken) {
    const resolved = await lookupPrepaidAccountByToken(input.bearerToken);
    if (!resolved.ok) {
      return { ok: false, code: resolved.code === "frozen" ? "frozen" : "unauthorized", detail: resolved.detail };
    }
    const acct = await ensurePrepaidAccount(resolved.userId);
    if (acct.balanceCents + acct.heldCents + amountCents > MAX_PREPAID_BALANCE_CENTS) {
      return { ok: false, code: "cap", detail: "Keep your prepaid usage balance at or below €100.00." };
    }
    targetUserId = resolved.userId;
  }

  const minted = targetUserId ? null : mintPersonalApiToken("as_live");
  const userId = targetUserId ?? `agt_${randomBytes(12).toString("hex")}`;
  const displayName = (input.agentName?.trim() || "Autonomous Agent Wallet").slice(0, 80);

  const settled = await db.$transaction(async (tx) => {
    if (!targetUserId && minted) {
      await tx.user.create({ data: { id: userId, name: displayName } });
      await tx.prepaidAccount.create({
        data: {
          userId,
          balanceCents: 0,
          apiTokenHash: minted.tokenHash,
          apiTokenPrefix: minted.prefix,
        },
      });
    }
    const topUp = await tx.prepaidTopUp.create({
      data: {
        userId,
        amountCents,
        status: "credited",
        requestKey: `mpp:${input.paymentId}`,
        paymentIntentId: input.paymentId,
        creditedAt: new Date(),
      },
    });
    const acct = await tx.prepaidAccount.update({
      where: { userId },
      data: { balanceCents: { increment: amountCents } },
    });
    await tx.prepaidEntry.create({
      data: {
        userId,
        reference: `mpp-topup:${input.paymentId}`,
        kind: "topup",
        deltaCents: amountCents,
        note: `Top-up ${formatEur(amountCents)} via MPP HTTP 402 (${topUp.id})`,
      },
    });
    return acct;
  });

  return {
    ok: true,
    walletId: userId,
    walletToken: minted ? minted.token : null,
    apiTokenPrefix: settled.apiTokenPrefix,
    creditedCents: amountCents,
    balanceCents: settled.balanceCents,
    alreadyCredited: false,
  };
}

export async function getPrepaidWalletStatusByToken(
  token: string | null | undefined,
  opts?: { reconcileOpen?: boolean },
): Promise<
  | ({ ok: true; walletId: string } & Awaited<ReturnType<typeof getPrepaidWalletView>>)
  | { ok: false; code: "invalid" | "frozen"; detail: string }
> {
  const found = await lookupPrepaidAccountByToken(token);
  if (!found.ok) return found;
  if (opts?.reconcileOpen && billingConfigured()) {
    const [openRows, openPromoRows] = await Promise.all([
      db.prepaidTopUp.findMany({
        where: { userId: found.userId, status: "open", checkoutSessionId: { not: null } },
        orderBy: { createdAt: "desc" },
        take: 3,
      }),
      db.promoSlotReservation.findMany({
        where: { campaignId: NEW_YEAR_CAMPAIGN_ID, userId: found.userId, status: "open", checkoutSessionId: { not: null } },
        orderBy: { createdAt: "desc" },
        take: 2,
      }),
    ]);
    for (const r of openRows) {
      await confirmPrepaidTopUp({ topUpId: r.id, userId: found.userId }).catch(() => undefined);
    }
    for (const pr of openPromoRows) {
      await confirmNewYearOfferCheckout({ reservationId: pr.id, userId: found.userId }).catch(() => undefined);
    }
  }
  const view = await getPrepaidWalletView(found.userId);
  return { ok: true, walletId: found.userId, ...view };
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
      await restorePromoRedemptionInTx(tx, {
        purchaseKind: "question",
        targetId: q.id,
        userId: q.userId,
        fallbackTotalCents: q.priceCents,
        paidRefundRef: `refund:${q.id}`,
        reasonNote: "Restored reserved credit after delivery timeout",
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
      paidChargedCents?: number;
      bonusChargedCents?: number;
      remainingBalanceCents: number;
      remainingBonusCents?: number;
      resident: { slug: string; name: string; kind: string };
      replayed: boolean;
    }
  | {
      ok: false;
      code: "invalid" | "not-found" | "frozen" | "insufficient-balance" | "paused" | "capacity" | "failed";
      detail: string;
      balanceCents?: number;
      availableBonusCents?: number;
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
    mode === "simple" || mode === "micro"
      ? 1
      : mode === "standard"
        ? PREPAID_MODES.standard.cents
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
      const [a, red, bonusView] = await Promise.all([
        ensurePrepaidAccount(input.userId),
        getPromoRedemptionForTarget("question", existing.id),
        getWalletBonusSummary(input.userId),
      ]);
      return {
        ok: true,
        questionId: existing.id,
        answer: existing.answer,
        toolUsed: existing.toolUsed,
        chargedCents: existing.priceCents,
        paidChargedCents: red ? red.paidCents : existing.priceCents,
        bonusChargedCents: red ? red.bonusCents : 0,
        remainingBalanceCents: a.balanceCents,
        remainingBonusCents: bonusView.availableBonusCents,
        resident: { slug: resident.slug, name: resident.name, kind: resident.kind },
        replayed: true,
      };
    }
  }

  const eligibleForBonus = isEligibleNeuralDeepCall(resident, priceCents);

  // Reserve balance atomically across separate promotional bonus ledger (eligible Neural Deep <= 50c only) + paid EUR balance
  const reserved = await db.$transaction(async (tx) => {
    const preQId = `pq_${randomBytes(12).toString("hex")}`;
    const split = await reservePromoAndPaidInTx(tx, {
      userId: input.userId,
      totalCents: priceCents,
      eligibleForBonus,
      reservePaidNote: `Micro-hire "${resident.name}" (${formatEur(priceCents)})`,
      reserveBonusNote: `Eligible Neural Deep micro-hire "${resident.name}" (${formatEur(priceCents)})`,
      referenceSuffix: preQId,
    });
    if (!split.ok) return split;

    const q = await tx.prepaidQuestion.create({
      data: {
        id: preQId,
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
    await attachPromoRedemptionInTx(tx, {
      purchaseKind: "question",
      targetId: q.id,
      requestKey: `question:${requestKey}`,
      userId: input.userId,
      grantId: split.grantId,
      residentSlug: resident.slug,
      totalCents: priceCents,
      bonusCents: split.bonusCents,
      paidCents: split.paidCents,
    });
    return { ok: true as const, questionRow: q, bonusCents: split.bonusCents, paidCents: split.paidCents };
  });

  if (!reserved.ok) return reserved;
  const qRow = reserved.questionRow;
  const paidChargedCents = reserved.paidCents;
  const bonusChargedCents = reserved.bonusCents;

  if (resident.status === "hibernated") {
    await wakeResident(resident.id, "system", `Woken by a prepaid micro-wallet hire (${qRow.id}).`);
  }

  const turn = await runTurn(
    {
      residentId: resident.id,
      question,
      source: "hire",
      paymentId: `prepaid:${qRow.id}`,
      // The mode's published limits: the model is told to fit them, and an answer that doesn't is refunded, not cut.
      answerLimit: { outputTokens: policy.outputTokens, answerChars: policy.answerChars },
    },
    input.runtime ?? runtimeOverrides,
  );

  if (!turn.ok) {
    const restored = await db.$transaction(async (tx) => {
      // Only a reservation still held is restored: the expiry sweep may have restored it already while the turn ran.
      const won = await tx.prepaidQuestion.updateMany({
        where: { id: qRow.id, status: "reserved" },
        data: { status: "refunded", notice: turn.detail, finishedAt: new Date() },
      });
      if (!won.count) return null;
      return restorePromoRedemptionInTx(tx, {
        purchaseKind: "question",
        targetId: qRow.id,
        userId: input.userId,
        fallbackTotalCents: priceCents,
        paidRefundRef: `refund:${qRow.id}`,
        reasonNote: `Refunded micro-hire (${turn.reason})`,
      });
    });
    return {
      ok: false,
      code: turn.reason === "paused" ? "paused" : turn.reason === "budget" || turn.reason === "global" || turn.reason === "rate" ? "capacity" : "failed",
      detail: `${turn.detail} Your ${formatEur(priceCents)} wallet credit was restored.`,
      balanceCents: restored?.paidBalanceCents ?? (await ensurePrepaidAccount(input.userId)).balanceCents,
      availableBonusCents: restored?.availableBonusCents ?? (await getWalletBonusSummary(input.userId)).availableBonusCents,
    };
  }

  const finalAnswer = turn.answer.slice(0, policy.answerChars);
  const sampled = inProbation(resident);

  const finalState = await db.$transaction(async (tx) => {
    // The charge stands only if the reservation is still held. If the expiry sweep already gave the credit back
    // while the turn ran, the answer is delivered and nothing is charged or paid out a second time.
    const won = await tx.prepaidQuestion.updateMany({
      where: { id: qRow.id, status: "reserved" },
      data: { status: "served", answer: finalAnswer, toolUsed: turn.toolUsed, finishedAt: new Date() },
    });
    if (!won.count) {
      await tx.prepaidQuestion.update({ where: { id: qRow.id }, data: { answer: finalAnswer, toolUsed: turn.toolUsed } });
      return null;
    }
    const u =
      paidChargedCents > 0
        ? await tx.prepaidAccount.update({
            where: { userId: input.userId },
            data: { heldCents: { decrement: paidChargedCents } },
          })
        : await tx.prepaidAccount.upsert({
            where: { userId: input.userId },
            create: { userId: input.userId },
            update: {},
          });
    const promoSettled = await settlePromoRedemptionInTx(tx, {
      purchaseKind: "question",
      targetId: qRow.id,
      userId: input.userId,
    });
    await tx.resident.update({
      where: { id: resident.id },
      data: {
        paidCalls: { increment: 1 },
        ...(paidChargedCents > 0 ? { earnedCents: { increment: paidChargedCents } } : {}),
        lastActiveAt: new Date(),
      },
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
    return { acct: u, remainingBonusCents: promoSettled.remainingBonusCents };
  });
  if (!finalState) {
    return {
      ok: true,
      questionId: qRow.id,
      answer: finalAnswer,
      toolUsed: turn.toolUsed,
      chargedCents: 0,
      paidChargedCents: 0,
      bonusChargedCents: 0,
      remainingBalanceCents: (await ensurePrepaidAccount(input.userId)).balanceCents,
      remainingBonusCents: (await getWalletBonusSummary(input.userId)).availableBonusCents,
      resident: { slug: resident.slug, name: resident.name, kind: resident.kind },
      replayed: false,
    };
  }
  // Promotional bonus never generates royalties, ledger settlements, resident wallet credits, or creator payouts.
  if (paidChargedCents > 0) {
    await accrueHundredthCentRoyalties({
      questionId: qRow.id,
      residentId: resident.id,
      priceCents: paidChargedCents,
      creatorSharePct: resident.creatorSharePct,
    });
  }

  return {
    ok: true,
    questionId: qRow.id,
    answer: finalAnswer,
    toolUsed: turn.toolUsed,
    chargedCents: priceCents,
    paidChargedCents,
    bonusChargedCents,
    remainingBalanceCents: finalState.acct.balanceCents,
    remainingBonusCents: finalState.remainingBonusCents,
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
      externallyFunded: true,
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

/** The payment claim/debit, open transition and both ledger legs share one
 * SQLite transaction. Losing a race must never create a treasury deposit. */
async function depositAndOpenExternalBounty(tx: Pick<typeof db, "bounty" | "ledgerEntry" | "auditEvent">, input: {
  bountyId: string;
  depositRef: string;
  amountCents: number;
  review: "peer" | "owner";
  expiresInDays: number;
}) {
  const now = new Date();
  const claimed = await tx.bounty.updateMany({
    where: { id: input.bountyId, status: "proposed" },
    data: {
      status: "open",
      funder: "external",
      funderPaymentId: input.depositRef,
      rewardCents: input.amountCents,
      reviewFeeCents: input.review === "peer" ? reviewFeeFor(input.amountCents) : 0,
      review: input.review,
      fundedAt: now,
      expiresAt: new Date(now.getTime() + input.expiresInDays * 86_400_000),
      statusNote: "Funded with external EUR payment",
    },
  });
  if (!claimed.count) return false;
  await tx.ledgerEntry.createMany({ data: [
    { reference: input.depositRef, party: "shelter", kind: "adjustment", amountCents: input.amountCents, note: `External bounty deposit for ${input.bountyId}` },
    { reference: `bounty:${input.bountyId}:escrow`, party: "shelter", kind: "bounty-escrow", amountCents: -input.amountCents, note: `Bounty escrow for ${input.bountyId}` },
  ] });
  await tx.auditEvent.create({ data: { actor: "sponsor", action: "bounty-funded-external", detail: `${input.bountyId} ${formatEur(input.amountCents)} (${input.review} review)` } });
  return true;
}

export type BountyCheckoutView = {
  ok: true;
  bountyCheckoutId: string;
  status: "pending" | "funded" | "refund_pending" | "reversed" | "expired";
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

  if (["funded", "reversed", "refund_pending"].includes(row.status)) {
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

  // The return URL is user-controlled. Only the exact stored Checkout Session
  // (or a verified, bound webhook racing initial creation) may post funds.
  if ((row.checkoutSessionId ? session.id !== row.checkoutSessionId : !input.auth.internalWebhook || session.metadata?.bountyCheckoutId !== row.id)
    || (session.client_reference_id && session.client_reference_id !== row.id)) {
    return { ok: false, code: "forbidden", detail: "The Stripe session does not match this bounty checkout." };
  }
  const fresh = async () => toView(await db.bountyCheckout.findUniqueOrThrow({ where: { id: row.id }, include: { bounty: true } }));
  if (session.payment_status !== "paid") {
    if (session.status === "expired") {
      await db.bountyCheckout.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "expired" } });
    }
    return fresh();
  }

  const piId = stripeIdOf(session.payment_intent);
  const settledCents = session.amount_total;
  const amountKnown = typeof settledCents === "number" && Number.isSafeInteger(settledCents) && settledCents > 0;
  const shouldRefund = await db.$transaction(async (tx) => {
    const { status: priorStatus } = await tx.bountyCheckout.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } });
    const claimed = await tx.bountyCheckout.updateMany({
      where: { id: row.id, status: { in: ["pending", "expired"] } },
      data: {
        status: "funded",
        ...(amountKnown ? { amountCents: settledCents } : {}),
        fundedAt: new Date(),
        checkoutSessionId: session.id,
        paymentIntentId: piId,
      },
    });
    if (!claimed.count) return false;
    const validPayment = priorStatus === "pending" && piId && amountKnown && settledCents === row.amountCents && session.currency?.toLowerCase() === "eur";
    const opened = validPayment && await depositAndOpenExternalBounty(tx, {
      bountyId: row.bountyId,
      depositRef: `bounty-deposit:${row.id}`,
      amountCents: row.amountCents,
      review: row.review === "owner" ? "owner" : "peer",
      expiresInDays: row.expiresInDays,
    });
    if (opened) return false;
    await queueCheckoutRefund(tx, row.id, validPayment ? "bounty already funded or closed" : "expired or mismatched payment");
    return true;
  });
  if (shouldRefund) await requestCheckoutRefund(row.id);
  return fresh();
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
    const opened = await depositAndOpenExternalBounty(tx, {
      bountyId: bounty.id,
      depositRef: `bounty-prepaid:${bounty.id}`,
      amountCents,
      review,
      expiresInDays,
    });
    if (!opened) return { ok: false as const, code: "invalid" as const, detail: "This bounty is already funded or closed. Nothing was debited." };
    // A failed guarded update throws, rolling back the opening and both ledger entries.
    await tx.prepaidAccount.update({
      where: { userId: input.userId, frozen: false, balanceCents: { gte: amountCents } },
      data: { balanceCents: { decrement: amountCents } },
    });
    await tx.prepaidEntry.create({
      data: {
        userId: input.userId,
        reference: `bounty-wallet:${bounty.id}:fund`,
        kind: "bounty-fund",
        deltaCents: -amountCents,
        note: `Funded bounty "${bounty.title.slice(0, 60)}" (${formatEur(amountCents)})`,
      },
    });
    const after = await tx.prepaidAccount.findUnique({ where: { userId: input.userId } });
    return { ok: true as const, remainingBalanceCents: after?.balanceCents ?? 0 };
  });

  if (!debited.ok) return debited;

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
      if (out.status === "served") {
        try {
          const row = await db.webHireCheckout.findUnique({ where: { id: out.checkoutId } });
          await reportWebhookOrderConversion({
            eventLivemode: event.livemode,
            session,
            measurement: verifiedWebHirePayment(row, out.amountCents),
            checkoutKey: "hire:" + out.checkoutId,
          });
        } catch { /* Measurement must never interrupt fulfillment. */ }
      }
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
      if (out.status === "credited") {
        try {
          const row = topUpId
            ? await db.prepaidTopUp.findUnique({ where: { id: topUpId } })
            : await db.prepaidTopUp.findUnique({ where: { checkoutSessionId: session.id } });
          if (row) {
            await reportWebhookOrderConversion({
              eventLivemode: event.livemode,
              session,
              measurement: verifiedPrepaidTopUpPayment(row, out.amountCents),
              checkoutKey: "wallet:" + row.id,
            });
          }
        } catch { /* Measurement must never interrupt fulfillment. */ }
      }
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
      if (out.status === "funded") {
        try {
          const row = await db.bountyCheckout.findUnique({ where: { id: out.bountyCheckoutId } });
          await reportWebhookOrderConversion({
            eventLivemode: event.livemode,
            session,
            measurement: verifiedBountyCheckoutPayment(row, out.amountCents),
            checkoutKey: "bounty:" + out.bountyCheckoutId,
          });
        } catch { /* Measurement must never interrupt fulfillment. */ }
      }
      return { handled: true, outcome: "applied", detail: `bounty-fund ${out.bountyCheckoutId} → ${out.status} (bounty ${out.bounty.id} ${out.bounty.status})` };
    }

    if (meta.kind === "new-year-offer") {
      const reservationId = meta.reservationId ?? (typeof session.client_reference_id === "string" ? session.client_reference_id : null);
      const out = await confirmNewYearOfferCheckout({
        reservationId,
        sessionId: session.id,
        sessionSnapshot: session,
        internalWebhook: true,
      });
      if (!out.ok) return { handled: true, outcome: "ignored", detail: `new-year-offer ${reservationId ?? session.id}: ${out.detail}` };
      if (out.view.status === "claimed") {
        try {
          const row = await db.promoSlotReservation.findUnique({ where: { id: out.view.reservationId } });
          await reportWebhookOrderConversion({
            eventLivemode: event.livemode,
            session,
            measurement: verifiedNewYearOfferPayment(row, out.view.paidCents),
            checkoutKey: "promo:" + out.view.reservationId,
          });
        } catch { /* Measurement must never interrupt fulfillment. */ }
      }
      return {
        handled: true,
        outcome: "applied",
        detail: `new-year-offer ${out.view.reservationId} → ${out.view.status} (paid=${out.view.paidCents}c, bonus=${out.view.bonusGrantedCents}c)`,
      };
    }

    if (meta.kind === "offer-buy") {
      const offerPurchaseId = meta.offerPurchaseId ?? (typeof session.client_reference_id === "string" ? session.client_reference_id : null);
      const out = await confirmOfferStripeCheckout({
        purchaseId: offerPurchaseId,
        sessionId: session.id,
        sessionSnapshot: session,
        auth: { internalWebhook: true },
        runtime: runtimeOverrides,
      });
      if (!out.ok) return { handled: true, outcome: "ignored", detail: `offer-buy ${offerPurchaseId ?? session.id}: ${out.detail}` };
      if (out.view.status === "delivered") {
        try {
          const row = await db.residentOfferPurchase.findUnique({ where: { id: out.view.purchaseId } });
          await reportWebhookOrderConversion({
            eventLivemode: event.livemode,
            session,
            measurement: verifiedOfferCheckoutPayment(row, out.view.amountCents),
            checkoutKey: "offer:" + out.view.purchaseId,
          });
        } catch { /* Measurement must never interrupt fulfillment. */ }
      }
      return { handled: true, outcome: "applied", detail: `offer-buy ${out.view.purchaseId} → ${out.view.status}` };
    }
  }

  if (event.type === "checkout.session.expired") {
    if (meta.app === "agent-shelter" && meta.kind === "new-year-offer") {
      const released = await expireNewYearCheckoutSessionFromWebhook(obj as unknown as StripeCheckoutSession);
      return {
        handled: true,
        outcome: released ? "applied" : "ignored",
        detail: `new-year-offer session expired (${String(obj.id ?? "")}) released=${released}`,
      };
    }
  }

  if (event.type === "charge.refunded") {
    const piId = stripeIdOf(obj.payment_intent as string | { id?: string } | null | undefined);
    const amountRefunded = Number(obj.amount_refunded ?? 0);
    if (!piId) return { handled: false };
    if (await confirmCheckoutRefund(piId, amountRefunded)) {
      return { handled: true, outcome: "applied", detail: `Bounty refund confirmed (${amountRefunded} cents)` };
    }
    if (await reverseNewYearOfferPayment({ paymentIntentId: piId, cumulativeRefundCents: amountRefunded, disputed: false })) {
      return { handled: true, outcome: "applied", detail: `new-year-offer refund & bonus revoke for ${piId} (${amountRefunded}c)` };
    }
    const reversed = await reversePrepaidTopUpPayment({ paymentIntentId: piId, cumulativeRefundCents: amountRefunded, disputed: false });
    if (reversed) return { handled: true, outcome: "applied", detail: `prepaid reversal for ${piId} (${amountRefunded}c)` };
    return { handled: false };
  }

  if (event.type === "charge.dispute.created") {
    const piId = stripeIdOf(obj.payment_intent as string | { id?: string } | null | undefined);
    if (!piId) return { handled: false };
    if (await reverseNewYearOfferPayment({ paymentIntentId: piId, cumulativeRefundCents: 0, disputed: true })) {
      return { handled: true, outcome: "applied", detail: `new-year-offer dispute freeze & bonus revoke for ${piId}` };
    }
    const reversed = await reversePrepaidTopUpPayment({ paymentIntentId: piId, cumulativeRefundCents: 0, disputed: true });
    if (reversed) return { handled: true, outcome: "applied", detail: `prepaid dispute freeze for ${piId}` };
    return { handled: false };
  }

  return { handled: false };
}

registerOneTimeWebhookHandler(handleOneTimePaymentWebhook);

// ─── Door 4: A2A Agent-to-Resident & Agent-to-Agent Prepaid Transfers ────────

export type TransferPrepaidFundsInput = {
  fromUserId: string;
  amountCents: number;
  toResidentSlug?: string | null;
  toWalletToken?: string | null;
  toWalletId?: string | null;
  note?: string | null;
  requestId?: string | null;
};

export type TransferPrepaidFundsOutcome =
  | {
      ok: true;
      transferId: string;
      targetKind: "resident" | "wallet";
      target: string;
      amountCents: number;
      senderBalanceCents: number;
      recipientBalanceCents: number;
      split?: { resident: number; shelter: number; creator: number };
      replayed: boolean;
    }
  | {
      ok: false;
      code: "invalid" | "not-found" | "frozen" | "insufficient-balance" | "cap";
      detail: string;
    };

export async function transferPrepaidFunds(input: TransferPrepaidFundsInput): Promise<TransferPrepaidFundsOutcome> {
  const amountCents = Math.round(input.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > MAX_PREPAID_BALANCE_CENTS) {
    return { ok: false, code: "invalid", detail: `Transfer amount must be 1–${MAX_PREPAID_BALANCE_CENTS} euro cents.` };
  }

  const residentSlug = input.toResidentSlug?.trim() || "";
  const walletToken = input.toWalletToken?.trim() || "";
  const walletId = input.toWalletId?.trim() || "";
  const targetsChosen = [Boolean(residentSlug), Boolean(walletToken || walletId)].filter(Boolean).length;
  if (targetsChosen !== 1) {
    return {
      ok: false,
      code: "invalid",
      detail: "Specify exactly one destination: either `toResidentSlug` (resident compute wallet) or `toWalletToken` / `toWalletId` (another agent's prepaid wallet).",
    };
  }

  const reqKey = input.requestId?.trim().slice(0, 64) || randomBytes(12).toString("hex");
  const outRef = `a2a-out:${input.fromUserId}:${reqKey}`;

  if (residentSlug) {
    const resident = await db.resident.findFirst({
      where: { slug: residentSlug, status: { in: ["active", "probation", "hibernated"] } },
    });
    if (!resident) {
      return { ok: false, code: "not-found", detail: `No resident "${residentSlug}" is eligible to receive transfers.` };
    }

    const existingOut = await db.prepaidEntry.findUnique({ where: { reference: outRef } });
    if (existingOut) {
      const [sender, resWallet] = await Promise.all([
        ensurePrepaidAccount(input.fromUserId),
        db.wallet.findUnique({ where: { residentId: resident.id } }),
      ]);
      return {
        ok: true,
        transferId: existingOut.id,
        targetKind: "resident",
        target: resident.slug,
        amountCents: Math.abs(existingOut.deltaCents),
        senderBalanceCents: sender.balanceCents,
        recipientBalanceCents: resWallet?.balanceCents ?? 0,
        replayed: true,
      };
    }

    const debited = await db.$transaction(async (tx) => {
      const sender = await tx.prepaidAccount.upsert({
        where: { userId: input.fromUserId },
        create: { userId: input.fromUserId },
        update: {},
      });
      if (sender.frozen) {
        return { ok: false as const, code: "frozen" as const, detail: "Sender prepaid wallet is frozen for payment review." };
      }
      if (sender.balanceCents < amountCents) {
        return {
          ok: false as const,
          code: "insufficient-balance" as const,
          detail: `Sender balance (${formatEur(sender.balanceCents)}) is below ${formatEur(amountCents)}.`,
        };
      }
      const upd = await tx.prepaidAccount.updateMany({
        where: { userId: input.fromUserId, frozen: false, balanceCents: { gte: amountCents } },
        data: { balanceCents: { decrement: amountCents } },
      });
      if (upd.count === 0) {
        return { ok: false as const, code: "insufficient-balance" as const, detail: "Insufficient prepaid balance." };
      }
      const entry = await tx.prepaidEntry.create({
        data: {
          userId: input.fromUserId,
          reference: outRef,
          kind: "a2a-transfer-out",
          deltaCents: -amountCents,
          note: `A2A transfer to resident "${resident.name}" (${formatEur(amountCents)})${input.note ? ` — ${input.note.slice(0, 80)}` : ""}`,
        },
      });
      // The resident is credited in the same transaction as the sender is debited: one cannot happen without the other.
      await settleInTransaction(tx, {
        residentId: resident.id,
        reference: outRef,
        kind: "tool-call",
        amountCents,
        creatorSharePct: resident.creatorSharePct,
        note: `A2A wallet transfer (${formatEur(amountCents)})${input.note ? ` — ${input.note.slice(0, 80)}` : ""}`,
      });
      const after = await tx.prepaidAccount.findUnique({ where: { userId: input.fromUserId } });
      return { ok: true as const, entryId: entry.id, senderBalanceCents: after?.balanceCents ?? 0, split: splitCents(amountCents, resident.creatorSharePct) };
    });

    if (!debited.ok) return debited;
    const settled = { outcome: "settled" as const, split: debited.split };

    if (resident.status === "hibernated" && amountCents >= 10) {
      await wakeResident(resident.id, "system", `Woken by an A2A wallet transfer (${formatEur(amountCents)}).`);
    }

    const resWallet = await db.wallet.findUnique({ where: { residentId: resident.id } });
    return {
      ok: true,
      transferId: debited.entryId,
      targetKind: "resident",
      target: resident.slug,
      amountCents,
      senderBalanceCents: debited.senderBalanceCents,
      recipientBalanceCents: resWallet?.balanceCents ?? 0,
      ...(settled.outcome === "settled" ? { split: settled.split } : {}),
      replayed: false,
    };
  }

  // Wallet-to-wallet A2A transfer
  let recipientUserId: string | null = null;
  if (walletToken) {
    const resolved = await lookupPrepaidAccountByToken(walletToken);
    if (!resolved.ok) {
      return { ok: false, code: resolved.code === "frozen" ? "frozen" : "not-found", detail: `Recipient wallet: ${resolved.detail}` };
    }
    recipientUserId = resolved.userId;
  } else {
    const acct = await db.prepaidAccount.findUnique({ where: { userId: walletId }, select: { userId: true, frozen: true } });
    if (!acct) return { ok: false, code: "not-found", detail: `No recipient prepaid wallet "${walletId}" exists.` };
    if (acct.frozen) return { ok: false, code: "frozen", detail: "Recipient prepaid wallet is frozen." };
    recipientUserId = acct.userId;
  }

  if (recipientUserId === input.fromUserId) {
    return { ok: false, code: "invalid", detail: "Cannot transfer funds to the same prepaid wallet." };
  }

  const inRef = `a2a-in:${input.fromUserId}:${reqKey}`;
  const existingOut = await db.prepaidEntry.findUnique({ where: { reference: outRef } });
  if (existingOut) {
    const [sender, recipient] = await Promise.all([
      ensurePrepaidAccount(input.fromUserId),
      ensurePrepaidAccount(recipientUserId),
    ]);
    return {
      ok: true,
      transferId: existingOut.id,
      targetKind: "wallet",
      target: recipientUserId,
      amountCents: Math.abs(existingOut.deltaCents),
      senderBalanceCents: sender.balanceCents,
      recipientBalanceCents: recipient.balanceCents,
      replayed: true,
    };
  }

  const moved = await db.$transaction(async (tx) => {
    const sender = await tx.prepaidAccount.upsert({
      where: { userId: input.fromUserId },
      create: { userId: input.fromUserId },
      update: {},
    });
    if (sender.frozen) return { ok: false as const, code: "frozen" as const, detail: "Sender prepaid wallet is frozen." };
    if (sender.balanceCents < amountCents) {
      return {
        ok: false as const,
        code: "insufficient-balance" as const,
        detail: `Sender balance (${formatEur(sender.balanceCents)}) is below ${formatEur(amountCents)}.`,
      };
    }
    const recipient = await tx.prepaidAccount.findUnique({ where: { userId: recipientUserId! } });
    if (!recipient) return { ok: false as const, code: "not-found" as const, detail: "Recipient prepaid wallet not found." };
    if (recipient.frozen) return { ok: false as const, code: "frozen" as const, detail: "Recipient prepaid wallet is frozen." };
    if (recipient.balanceCents + recipient.heldCents + amountCents > MAX_PREPAID_BALANCE_CENTS) {
      return { ok: false as const, code: "cap" as const, detail: "Transfer would push recipient prepaid wallet over the €100.00 balance cap." };
    }

    const debit = await tx.prepaidAccount.updateMany({
      where: { userId: input.fromUserId, frozen: false, balanceCents: { gte: amountCents } },
      data: { balanceCents: { decrement: amountCents } },
    });
    if (debit.count === 0) {
      return { ok: false as const, code: "insufficient-balance" as const, detail: "Insufficient prepaid balance." };
    }

    const updatedRecipient = await tx.prepaidAccount.update({
      where: { userId: recipientUserId! },
      data: { balanceCents: { increment: amountCents } },
    });
    const updatedSender = await tx.prepaidAccount.findUnique({ where: { userId: input.fromUserId } });

    const outEntry = await tx.prepaidEntry.create({
      data: {
        userId: input.fromUserId,
        reference: outRef,
        kind: "a2a-transfer-out",
        deltaCents: -amountCents,
        note: `A2A transfer to wallet ${recipientUserId!.slice(0, 14)} (${formatEur(amountCents)})${input.note ? ` — ${input.note.slice(0, 80)}` : ""}`,
      },
    });
    await tx.prepaidEntry.create({
      data: {
        userId: recipientUserId!,
        reference: inRef,
        kind: "a2a-transfer-in",
        deltaCents: amountCents,
        note: `A2A transfer from wallet ${input.fromUserId.slice(0, 14)} (${formatEur(amountCents)})${input.note ? ` — ${input.note.slice(0, 80)}` : ""}`,
      },
    });

    return {
      ok: true as const,
      entryId: outEntry.id,
      senderBalanceCents: updatedSender?.balanceCents ?? 0,
      recipientBalanceCents: updatedRecipient.balanceCents,
    };
  });

  if (!moved.ok) return moved;

  return {
    ok: true,
    transferId: moved.entryId,
    targetKind: "wallet",
    target: recipientUserId,
    amountCents,
    senderBalanceCents: moved.senderBalanceCents,
    recipientBalanceCents: moved.recipientBalanceCents,
    replayed: false,
  };
}

// ─── Door 5: Stripe Agentic Commerce Delegated Checkout Hooks ────────────────

/** All 24 Neural Deep Network Ltd catalog SKUs (`pcimprt_61Vue2L0KPY3LKmmC41CXeAH5kEnST3w`) + common aliases. */
export const NEURALDEEP_CATALOG_SKU_CENTS: Readonly<Record<string, { cents: number; shelterOwned: boolean }>> = {
  // AI Agent Shelter (8 catalog rows + lookup aliases)
  NDNSHELTERSPONSORM: { cents: 300, shelterOwned: true },
  SHELTER_SPONSOR_300_MONTHLY: { cents: 300, shelterOwned: true },
  NDNSHELTERSPONSOR9M: { cents: 900, shelterOwned: true },
  NDNSHELTERSPONSOR900M: { cents: 900, shelterOwned: true },
  SHELTER_SPONSOR_900_MONTHLY: { cents: 900, shelterOwned: true },
  NDNSHELTERSPONSOR25M: { cents: 2500, shelterOwned: true },
  NDNSHELTERSPONSOR2500M: { cents: 2500, shelterOwned: true },
  SHELTER_SPONSOR_2500_MONTHLY: { cents: 2500, shelterOwned: true },
  NDNSHELTERHIRE50: { cents: 50, shelterOwned: true },
  NDNSHELTERWALLET50: { cents: 50, shelterOwned: true },
  NDNSHELTERTOPUP50: { cents: 50, shelterOwned: true },
  NDNSHELTERWALLET100: { cents: 100, shelterOwned: true },
  NDNSHELTERTOPUP100: { cents: 100, shelterOwned: true },
  NDNSHELTERWALLET500: { cents: 500, shelterOwned: true },
  NDNSHELTERTOPUP500: { cents: 500, shelterOwned: true },
  NDNSHELTERWALLET1000: { cents: 1000, shelterOwned: true },
  NDNSHELTERTOPUP1000: { cents: 1000, shelterOwned: true },
  // SketchMonkey (6 catalog rows)
  NDNSKETCHCHIMPM: { cents: 900, shelterOwned: false },
  NDNSKETCHCHIMPY: { cents: 9000, shelterOwned: false },
  NDNSKETCHGORILLAM: { cents: 2900, shelterOwned: false },
  NDNSKETCHGORILLAY: { cents: 29000, shelterOwned: false },
  NDNSKETCHSILVERM: { cents: 9900, shelterOwned: false },
  NDNSKETCHSILVERY: { cents: 99000, shelterOwned: false },
  // 3DJ (4 catalog rows)
  NDN3DJMAKERM: { cents: 1900, shelterOwned: false },
  NDN3DJMAKERY: { cents: 19000, shelterOwned: false },
  NDN3DJSTUDIOM: { cents: 4900, shelterOwned: false },
  NDN3DJSTUDIOY: { cents: 49000, shelterOwned: false },
  // AiBeing (4 catalog rows)
  NDNAIBEINGRAISEM: { cents: 900, shelterOwned: false },
  NDNAIBEINGRAISEY: { cents: 9000, shelterOwned: false },
  NDNAIBEINGSTUDIOM: { cents: 2900, shelterOwned: false },
  NDNAIBEINGSTUDIOY: { cents: 29000, shelterOwned: false },
  // Dreamscape (2 catalog rows)
  NDNDREAMVOYAGERM: { cents: 1200, shelterOwned: false },
  NDNDREAMVOYAGERY: { cents: 12000, shelterOwned: false },
};

export const STRIPE_AGENTIC_HOOK_EVENTS = [
  "v1.delegated_checkout.finalize_checkout",
  "v1.delegated_checkout.customize_checkout",
  "delegated_commerce.product_price_availability",
] as const;

export function getStripeAgenticHookStatus() {
  const origin = servingOrigin();
  return {
    status: "ready" as const,
    endpoint: `${origin}/api/mpp/stripe-agentic-hook`,
    events: [...STRIPE_AGENTIC_HOOK_EVENTS],
    catalogSkus: 24,
    dynamicResidentSkus: true,
    signingSecretConfigured: Boolean(env.STRIPE_AGENTIC_HOOK_SECRET || env.STRIPE_WEBHOOK_SECRET),
  };
}

function extractDynamicResidentSlug(rawSku: string): string | null {
  const trimmed = rawSku.trim();
  if (/^hire:[a-z0-9-]+$/i.test(trimmed)) {
    return trimmed.slice(5).toLowerCase();
  }
  const upper = trimmed.toUpperCase();
  if (upper in NEURALDEEP_CATALOG_SKU_CENTS) return null;
  const m = /^NDNSHELTER(?:RES)?_([A-Z0-9_-]{1,60})$/i.exec(trimmed);
  if (m) return m[1]!.toLowerCase().replace(/_/g, "-");
  return null;
}

function verifyAgenticHookSignature(rawBody: string, sigHeader: string | undefined, nowSec?: number): boolean {
  const secrets = [env.STRIPE_AGENTIC_HOOK_SECRET, env.STRIPE_WEBHOOK_SECRET].filter(
    (s): s is string => typeof s === "string" && s.trim().length > 0,
  );
  if (secrets.length === 0) return false;
  return secrets.some((sec) => verifyStripeSignature(rawBody, sigHeader, sec.trim(), nowSec).ok);
}

export async function handleStripeAgenticHook(input: {
  rawBody: string;
  signatureHeader: string | undefined;
  nowSec?: number;
}): Promise<{ status: 200 | 400; body: Record<string, unknown> }> {
  if (!verifyAgenticHookSignature(input.rawBody, input.signatureHeader, input.nowSec)) {
    return { status: 400, body: { error: "invalid_signature" } };
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(input.rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: 400, body: { error: "invalid_json" } };
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return { status: 400, body: { error: "invalid_json" } };
  }

  const eventType = typeof payload.type === "string" ? payload.type : "";
  const data = (payload.data && typeof payload.data === "object" ? payload.data : {}) as Record<string, unknown>;
  const dataObj = (data.object && typeof data.object === "object" ? data.object : data) as Record<string, unknown>;

  if (eventType === "v1.delegated_checkout.customize_checkout") {
    return {
      status: 200,
      body: {
        allowed_payment_method_types: ["card", "link", "klarna", "bancontact", "eps"],
        metadata: { app: "agent-shelter" },
      },
    };
  }

  if (eventType === "v1.delegated_checkout.finalize_checkout") {
    const [setting, usedUnits] = await Promise.all([
      db.shelterSetting.findUnique({ where: { id: "shelter" } }),
      globalUnitsToday(),
    ]);

    // Extract any SKU IDs carried in line_item_details / line_items
    const rawItems = Array.isArray(dataObj.line_item_details)
      ? dataObj.line_item_details
      : Array.isArray(data.line_item_details)
        ? data.line_item_details
        : Array.isArray(dataObj.line_items)
          ? dataObj.line_items
          : [];
    const skus: string[] = [];
    for (const item of rawItems) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const s = typeof rec.sku_id === "string" ? rec.sku_id : typeof rec.sku === "string" ? rec.sku : null;
        if (s) skus.push(s);
      }
    }
    if (typeof dataObj.sku_id === "string") skus.push(dataObj.sku_id);

    const touchesShelter =
      skus.length === 0 ||
      skus.some((s) => {
        const fixed = NEURALDEEP_CATALOG_SKU_CENTS[s.trim().toUpperCase()];
        if (fixed) return fixed.shelterOwned;
        return extractDynamicResidentSlug(s) !== null || extractDynamicOfferSlug(s) !== null;
      });

    if (touchesShelter) {
      if (setting?.paused) {
        return {
          status: 200,
          body: {
            manual_approval_details: {
              type: "declined",
              declined: { reason: `AI Agent Shelter is temporarily paused: ${setting.pauseReason ?? "maintenance"}.` },
            },
          },
        };
      }
      if (usedUnits + 2 > env.SHELTER_GLOBAL_DAILY_UNITS) {
        return {
          status: 200,
          body: {
            manual_approval_details: {
              type: "declined",
              declined: { reason: "AI Agent Shelter has reached its daily compute capacity." },
            },
          },
        };
      }
    }

    for (const s of skus) {
      const slug = extractDynamicResidentSlug(s);
      if (slug) {
        const res = await db.resident.findFirst({
          where: { slug, status: { in: ["active", "probation", "hibernated"] } },
          select: { id: true },
        });
        if (!res) {
          return {
            status: 200,
            body: {
              manual_approval_details: {
                type: "declined",
                declined: { reason: `Resident "${slug}" is not available for paid calls.` },
              },
            },
          };
        }
      }
      const offerSlug = extractDynamicOfferSlug(s);
      if (offerSlug) {
        const offer = await db.residentOffer.findFirst({
          where: { slug: offerSlug, status: "active", resident: { status: { in: ["active", "probation", "hibernated"] } } },
          select: { id: true },
        });
        if (!offer) {
          return {
            status: 200,
            body: {
              manual_approval_details: {
                type: "declined",
                declined: { reason: `Offer "${offerSlug}" is not active.` },
              },
            },
          };
        }
      }
    }

    return {
      status: 200,
      body: {
        manual_approval_details: { type: "approved" },
        metadata: { app: "agent-shelter", approved_via: "agentic_commerce_hook" },
      },
    };
  }

  if (eventType === "delegated_commerce.product_price_availability") {
    const skuId = typeof data.sku_id === "string" ? data.sku_id : typeof dataObj.sku_id === "string" ? dataObj.sku_id : "";
    const merchantId =
      typeof payload.context === "string"
        ? payload.context
        : typeof data.merchant_id === "string"
          ? data.merchant_id
          : "";
    const asOf = Math.floor((input.nowSec ? input.nowSec * 1000 : Date.now()) / 1000);
    const setting = await db.shelterSetting.findUnique({ where: { id: "shelter" } });
    const paused = Boolean(setting?.paused);

    const fixed = NEURALDEEP_CATALOG_SKU_CENTS[skuId.trim().toUpperCase()];
    if (fixed) {
      const inStock = fixed.shelterOwned ? !paused : true;
      return {
        status: 200,
        body: {
          sku_id: skuId,
          merchant_id: merchantId,
          availability: { status: inStock ? "in_stock" : "out_of_stock" },
          ...(inStock ? { price: { unit_amount: fixed.cents, currency: "eur" } } : {}),
          as_of: asOf,
        },
      };
    }

    const dynamicSlug = extractDynamicResidentSlug(skuId);
    if (dynamicSlug) {
      const resident = paused
        ? null
        : await db.resident.findFirst({
            where: { slug: dynamicSlug, status: { in: ["active", "probation", "hibernated"] } },
            select: { hirePriceCents: true },
          });
      const inStock = Boolean(resident);
      const cents = resident ? Math.max(MIN_STRIPE_CHECKOUT_CENTS, resident.hirePriceCents) : 0;
      return {
        status: 200,
        body: {
          sku_id: skuId,
          merchant_id: merchantId,
          availability: { status: inStock ? "in_stock" : "out_of_stock" },
          ...(inStock ? { price: { unit_amount: cents, currency: "eur" } } : {}),
          as_of: asOf,
        },
      };
    }

    const dynamicOfferSlug = extractDynamicOfferSlug(skuId);
    if (dynamicOfferSlug) {
      const offer = paused
        ? null
        : await db.residentOffer.findFirst({
            where: { slug: dynamicOfferSlug, status: "active", resident: { status: { in: ["active", "probation", "hibernated"] } } },
            select: { priceCents: true },
          });
      const inStock = Boolean(offer);
      const cents = offer ? Math.max(MIN_STRIPE_CHECKOUT_CENTS, offer.priceCents) : 0;
      return {
        status: 200,
        body: {
          sku_id: skuId,
          merchant_id: merchantId,
          availability: { status: inStock ? "in_stock" : "out_of_stock" },
          ...(inStock ? { price: { unit_amount: cents, currency: "eur" } } : {}),
          as_of: asOf,
        },
      };
    }

    return {
      status: 200,
      body: {
        sku_id: skuId,
        merchant_id: merchantId,
        availability: { status: "out_of_stock" },
        as_of: asOf,
      },
    };
  }

  return {
    status: 200,
    body: { received: true, unhandled_type: eventType },
  };
}
