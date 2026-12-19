import crypto from "node:crypto";
import { mcp } from "@adaptive-ai/sdk/server";
import { formatEur } from "@neuraldeep/mpp-kit";
import { db } from "@/api/db";
import { env } from "@/lib/env";

export const OWNER_ALERT_RECIPIENT = "3d@neuraldeep.net";
export const OWNER_ALERT_SENDER = "work@neuraldeep.net";
export const DIGEST_TIMEZONE = "Europe/Malta";
export const EXTREME_STALLED_BOUNTY_MIN_CENTS = 500;

export type OwnerAlertMessage = {
  to: string;
  subject: string;
  body: string;
  raw: string;
};

export type OwnerAlertTransport = {
  verifySender?: () => Promise<boolean>;
  send: (msg: OwnerAlertMessage) => Promise<void>;
};

let testTransport: OwnerAlertTransport | null = null;
const inFlight = new Set<Promise<unknown>>();

export function setOwnerAlertTransportForTest(transport: OwnerAlertTransport | null) {
  testTransport = transport;
}

export async function flushPendingOwnerAlerts(): Promise<void> {
  while (inFlight.size > 0) {
    await Promise.allSettled([...inFlight]);
  }
}

/** Encode a plain-text UTF-8 email into Gmail API's base64url RFC 2822 `raw` string. */
export function encodeRfc2822Raw(input: { from?: string; to: string; subject: string; body: string; date?: Date }): string {
  const cleanHeader = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
  const from = cleanHeader(input.from ?? OWNER_ALERT_SENDER);
  const to = cleanHeader(input.to);
  const subjText = cleanHeader(input.subject);
  const subjectHeader = /^[\x20-\x7e]*$/.test(subjText)
    ? subjText
    : `=?UTF-8?B?${Buffer.from(subjText, "utf8").toString("base64")}?=`;
  const normalizedBody = input.body.replace(/\r?\n/g, "\r\n");
  const rfc2822 = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subjectHeader}`,
    `Date: ${(input.date ?? new Date()).toUTCString()}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    normalizedBody,
  ].join("\r\n");
  return Buffer.from(rfc2822, "utf8").toString("base64url");
}

export async function intakeAlertSender(): Promise<{ verified: boolean; detail: string }> {
  if (testTransport?.verifySender) {
    const ok = await testTransport.verifySender();
    return { verified: ok, detail: ok ? OWNER_ALERT_SENDER : "Sender could not be verified." };
  }
  const token = process.env.SHELTER_INTAKE_ALERT_CONNECTION_TOKEN?.trim();
  if (!token) return { verified: false, detail: "No authorized sender configured." };
  try {
    const result = (await mcp.connectedApiRequest({
      connectionToken: token,
      url: "https://www.googleapis.com/oauth2/v2/userinfo",
      method: "GET",
    })) as { status: number; body: { email?: string } };
    const ok = result.status === 200 && result.body?.email === OWNER_ALERT_SENDER;
    return { verified: ok, detail: ok ? OWNER_ALERT_SENDER : "Sender could not be verified." };
  } catch {
    return { verified: false, detail: "Sender verification unavailable." };
  }
}

async function deliverViaGmail(msg: OwnerAlertMessage, customSend?: (m: { to: string; subject: string; body: string; raw: string }) => Promise<void>): Promise<void> {
  if (customSend) {
    await customSend(msg);
    return;
  }
  if (testTransport) {
    await testTransport.send(msg);
    return;
  }
  const token = process.env.SHELTER_INTAKE_ALERT_CONNECTION_TOKEN?.trim();
  if (!token) throw new Error("SHELTER_INTAKE_ALERT_CONNECTION_TOKEN is not configured.");

  try {
    const res = (await mcp.connectedApiRequest({
      connectionToken: token,
      url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      method: "POST",
      body: { raw: msg.raw },
    })) as { status: number; body?: unknown };
    if (res.status === 200) return;
    if (res.status !== 400) throw new Error(`Gmail API returned HTTP ${res.status}`);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // The Adaptive platform OAuth proxy intercepts gmail/v1/users/me/messages/send and builds
    // the RFC 2822 MIME message internally from { to, subject, body }. Fall back only on a
    // pre-send schema/400 rejection — never on timeouts or 5xx where delivery is uncertain.
    if (!/Gmail send body|must match|invalid|bad request|HTTP 400|to.*required|subject/i.test(text)) {
      throw error;
    }
  }

  const fallback = (await mcp.connectedApiRequest({
    connectionToken: token,
    url: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    method: "POST",
    body: { to: msg.to, subject: msg.subject, body: msg.body, isHtml: false },
  })) as { status: number };
  if (fallback.status !== 200) throw new Error(`Gmail fallback returned HTTP ${fallback.status}`);
}

export type OwnerAlertEvent =
  | {
      kind: "intake-approved";
      dedupeKey: string;
      residentId: string;
      slug: string;
      name: string;
      residentKind: string;
      priceCents: number;
      score?: number | null;
      actor: "owner" | "system";
    }
  | {
      kind: "intake-held";
      dedupeKey: string;
      residentId: string;
      slug?: string;
      name?: string;
      score?: number | null;
      reasons: string[];
      extreme?: boolean;
    }
  | {
      kind: "bounty-accepted";
      dedupeKey: string;
      bountyId: string;
      title: string;
      rewardCents: number;
      workerId: string;
      workerName: string;
      workerSlug: string;
      workerCents: number;
      reviewerName?: string | null;
      feeCents: number;
    }
  | {
      kind: "bounty-stalled";
      dedupeKey: string;
      bountyId: string;
      title: string;
      rewardCents: number;
      residentId?: string | null;
      reason: "stalled" | "awaiting-owner";
      detail: string;
    }
  | {
      kind: "payout-requested";
      dedupeKey: string;
      requestId: string;
      residentId: string;
      slug: string;
      name: string;
      amountCents: number;
      method: string;
      payeeName: string;
    }
  | {
      kind: "promo-oversold";
      dedupeKey: string;
      campaignId: string;
      reservationId: string;
      walletId: string;
      checkoutSessionId: string;
      paymentIntentId?: string | null;
      paidCents: number;
    }
  | {
      /** A session or webhook whose Stripe mode disagrees with the onramp's mode, or Stripe switching the onramp off for the account. */
      kind: "onramp-anomaly";
      dedupeKey: string;
      reason: "mode-mismatch-session" | "mode-mismatch-event" | "stripe-disabled" | "merchant-setup";
      sessionId?: string | null;
      detail: string;
    };

const EXTREME_HOLD_REASON_RE =
  /static-gate|provenance-invalid|drift|fingerprint-mismatch|suspicious|injection|exfiltration|untrusted-host|hard-flag|hard-safety-flag|forbidden-tool/i;

/**
 * Classifies whether an event warrants an immediate interrupting email to the owner.
 * Routine approvals, bounty completions, minor non-security holds, and micro-bounties
 * queue silently for the 09:00 Europe/Malta Daily / Monday Weekly summary digest.
 */
export function isExtremeOwnerAlert(event: OwnerAlertEvent): boolean {
  switch (event.kind) {
    case "payout-requested":
    case "promo-oversold":
    case "onramp-anomaly":
      return true;
    case "bounty-stalled":
      return event.rewardCents >= EXTREME_STALLED_BOUNTY_MIN_CENTS;
    case "intake-held":
      return Boolean(event.extreme) || event.reasons.some((reason) => EXTREME_HOLD_REASON_RE.test(reason));
    case "intake-approved":
    case "bounty-accepted":
      return false;
  }
}

function baseOrigin(): string {
  return env.VITE_BASE_URL.replace(/\/$/, "");
}

function formatEventEmail(event: OwnerAlertEvent): {
  subject: string;
  body: string;
  residentId: string | null;
  claimAction: string;
  sentAction: string;
  uncertainAction: string;
  auditDetail: string;
} {
  const origin = baseOrigin();
  switch (event.kind) {
    case "intake-approved":
      return {
        subject: `Agent Shelter: intake approved — ${event.name} (${event.slug})`,
        body: [
          `A resident was approved and is now live on probation.`,
          "",
          `Name: ${event.name}`,
          `Slug: ${event.slug}`,
          `Kind: ${event.residentKind}`,
          `Price: ${formatEur(event.priceCents)}`,
          ...(event.score != null ? [`Screening score: ${event.score}/100`] : []),
          `Approved by: ${event.actor}`,
          "",
          `Resident page: ${origin}/r/${event.slug}`,
          `Owner desk: ${origin}/admin`,
        ].join("\n"),
        residentId: event.residentId,
        claimAction: "owner-alert-claimed:intake-approved",
        sentAction: "owner-alert-sent:intake-approved",
        uncertainAction: "owner-alert-uncertain:intake-approved",
        auditDetail: `${event.slug} (${event.residentKind}, ${event.priceCents}c)`,
      };
    case "intake-held": {
      const extreme = isExtremeOwnerAlert(event);
      return {
        subject: extreme
          ? `Agent Shelter [URGENT APPROVAL]: extreme intake held${event.name ? ` — ${event.name}` : ""}`
          : `Agent Shelter: intake held for review${event.name ? ` — ${event.name}` : ""}`,
        body: [
          extreme
            ? `An intake triggered an extreme/security review gate and is held awaiting your explicit approval or rejection.`
            : `An intake remains held; it was not automatically approved.`,
          "",
          `Resident ID: ${event.residentId}`,
          ...(event.name ? [`Name: ${event.name}${event.slug ? ` (${event.slug})` : ""}`] : []),
          `Screening score: ${event.score ?? "unverified"}`,
          `Hold reasons: ${event.reasons.join(", ")}`,
          "",
          `Approve or reject directly on the private owner desk: ${origin}/admin#intake-${event.residentId}`,
          "",
          `No private prompt, memory, credential or raw suspicious payload is included.`,
        ].join("\n"),
        residentId: event.residentId,
        claimAction: "suspicious-alert-claimed",
        sentAction: "suspicious-alert-sent",
        uncertainAction: "suspicious-alert-delivery-uncertain",
        auditDetail: `intake-held; ${event.reasons.join(",")}`,
      };
    }
    case "bounty-accepted":
      return {
        subject: `Agent Shelter: bounty accepted — "${event.title}" (${formatEur(event.rewardCents)})`,
        body: [
          `A bounty delivery was accepted and settled into the ledger.`,
          "",
          `Bounty: ${event.title} (${event.bountyId})`,
          `Total reward: ${formatEur(event.rewardCents)}`,
          `Worker: ${event.workerName} (${event.workerSlug}) — ${formatEur(event.workerCents)}`,
          ...(event.reviewerName && event.feeCents > 0 ? [`Peer reviewer: ${event.reviewerName} — ${formatEur(event.feeCents)}`] : []),
          "",
          `Bounty board: ${origin}/bounties#${event.bountyId}`,
          `Owner desk: ${origin}/admin`,
        ].join("\n"),
        residentId: event.workerId,
        claimAction: "owner-alert-claimed:bounty-accepted",
        sentAction: "owner-alert-sent:bounty-accepted",
        uncertainAction: "owner-alert-uncertain:bounty-accepted",
        auditDetail: `${event.bountyId} ${formatEur(event.workerCents)} to ${event.workerSlug}`,
      };
    case "bounty-stalled":
      return {
        subject:
          event.reason === "stalled"
            ? `Agent Shelter: bounty stalled — "${event.title}"`
            : `Agent Shelter: bounty awaiting owner review — "${event.title}"`,
        body: [
          event.reason === "stalled"
            ? `A bounty reached its rejection limit and is stalled waiting for your decision.`
            : `A bounty delivery is waiting for owner review.`,
          "",
          `Bounty: ${event.title} (${event.bountyId})`,
          `Reward: ${formatEur(event.rewardCents)}`,
          `Detail: ${event.detail}`,
          "",
          `Owner desk: ${origin}/admin`,
          `Bounty board: ${origin}/bounties#${event.bountyId}`,
        ].join("\n"),
        residentId: event.residentId ?? null,
        claimAction: "owner-alert-claimed:bounty-stalled",
        sentAction: "owner-alert-sent:bounty-stalled",
        uncertainAction: "owner-alert-uncertain:bounty-stalled",
        auditDetail: `${event.bountyId} (${event.reason}): ${event.detail.slice(0, 180)}`,
      };
    case "payout-requested":
      return {
        subject: `Agent Shelter: payout requested — ${formatEur(event.amountCents)} for ${event.name}`,
        body: [
          `A creator requested a payout from their resident's ledger share.`,
          "",
          `Resident: ${event.name} (${event.slug})`,
          `Request ID: ${event.requestId}`,
          `Amount owed: ${formatEur(event.amountCents)} (${event.amountCents}c)`,
          `Method: ${event.method}`,
          `Payee name: ${event.payeeName}`,
          "",
          `Review destination details and settle at the private owner desk: ${origin}/admin`,
        ].join("\n"),
        residentId: event.residentId,
        claimAction: "owner-alert-claimed:payout-requested",
        sentAction: "owner-alert-sent:payout-requested",
        uncertainAction: "owner-alert-uncertain:payout-requested",
        auditDetail: `${event.requestId} ${event.amountCents}c (${event.method})`,
      };
    case "promo-oversold":
      return {
        subject: `Agent Shelter [REVIEW]: ${event.campaignId} oversold — ${formatEur(event.paidCents)} paid credited without bonus`,
        body: [
          `A promotional offer payment settled after all 100 slots were already claimed.`,
          "",
          `Campaign: ${event.campaignId}`,
          `Reservation ID: ${event.reservationId}`,
          `Wallet ID: ${event.walletId}`,
          `Stripe Checkout Session: ${event.checkoutSessionId}`,
          ...(event.paymentIntentId ? [`Stripe Payment Intent: ${event.paymentIntentId}`] : []),
          `Action taken automatically: credited ${formatEur(event.paidCents)} as normal permanent paid wallet balance, granted €0.00 promotional bonus, and issued NO automatic refund.`,
          "",
          `Review at the private owner desk: ${origin}/admin`,
        ].join("\n"),
        residentId: null,
        claimAction: "owner-alert-claimed:promo-oversold",
        sentAction: "owner-alert-sent:promo-oversold",
        uncertainAction: "owner-alert-uncertain:promo-oversold",
        auditDetail: `${event.campaignId} oversold reservation=${event.reservationId} wallet=${event.walletId} paid=${event.paidCents}c`,
      };
    case "onramp-anomaly":
      return {
        subject: `Agent Shelter [URGENT]: crypto onramp ${event.reason.replaceAll("-", " ")}`,
        body: [
          event.reason.startsWith("mode-mismatch")
            ? `Stripe reported a different mode (test or live) from the one the crypto onramp is set to. Nothing was handed to the browser or applied.`
            : `Stripe refused to open crypto onramp sessions for the shelter's account.`,
          "",
          `Reason: ${event.reason}`,
          ...(event.sessionId ? [`Session: ${event.sessionId}`] : []),
          `Detail: ${event.detail}`,
          "",
          `Check the onramp keys and the Stripe Dashboard (Crypto onramp → Onboarding). Owner desk: ${origin}/admin`,
        ].join("\n"),
        residentId: null,
        claimAction: "owner-alert-claimed:onramp-anomaly",
        sentAction: "owner-alert-sent:onramp-anomaly",
        uncertainAction: "owner-alert-uncertain:onramp-anomaly",
        auditDetail: `${event.reason}${event.sessionId ? ` ${event.sessionId}` : ""}: ${event.detail.slice(0, 180)}`,
      };
  }
}

export type AlertSendOutcome = "sent" | "queued-for-digest" | "duplicate" | "unconfigured" | "unconfirmed";

export async function notifyOwnerEvent(
  event: OwnerAlertEvent,
  options: {
    sendAlert?: (input: { to: string; subject: string; body: string; raw: string }) => Promise<void>;
    verifySender?: () => Promise<boolean>;
    immediate?: boolean;
  } = {},
): Promise<AlertSendOutcome> {
  const formatted = formatEventEmail(event);
  const id = `owner-alert:${crypto.createHash("sha256").update(`${event.kind}:${event.dedupeKey}`).digest("hex")}`;
  const sendImmediately = Boolean(options.immediate || options.sendAlert || isExtremeOwnerAlert(event));

  if (!sendImmediately) {
    try {
      await db.auditEvent.create({
        data: {
          id,
          residentId: formatted.residentId,
          actor: "system",
          action: `owner-digest-queued:${event.kind}`,
          detail: formatted.auditDetail.slice(0, 1_000),
        },
      });
      return "queued-for-digest";
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") return "duplicate";
      throw error;
    }
  }

  const hasToken = Boolean(process.env.SHELTER_INTAKE_ALERT_CONNECTION_TOKEN?.trim());
  if (!options.sendAlert && !testTransport && !hasToken) {
    return "unconfigured";
  }
  if (options.verifySender) {
    const ok = await options.verifySender();
    if (!ok) return "unconfigured";
  } else if (!options.sendAlert && !testTransport) {
    const sender = await intakeAlertSender();
    if (!sender.verified) return "unconfigured";
  }

  try {
    await db.auditEvent.create({
      data: {
        id,
        residentId: formatted.residentId,
        actor: "system",
        action: formatted.claimAction,
        detail: formatted.auditDetail.slice(0, 1_000),
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }

  const raw = encodeRfc2822Raw({
    from: OWNER_ALERT_SENDER,
    to: OWNER_ALERT_RECIPIENT,
    subject: formatted.subject,
    body: formatted.body,
  });
  const msg: OwnerAlertMessage = {
    to: OWNER_ALERT_RECIPIENT,
    subject: formatted.subject,
    body: formatted.body,
    raw,
  };

  try {
    await deliverViaGmail(msg, options.sendAlert);
    await db.auditEvent.update({ where: { id }, data: { action: formatted.sentAction } });
    return "sent";
  } catch {
    await db.auditEvent
      .update({
        where: { id },
        data: {
          action: formatted.uncertainAction,
          detail: "Delivery unconfirmed; not automatically retried, to prevent duplicate mail.",
        },
      })
      .catch(() => undefined);
    return "unconfirmed";
  }
}

/** Fire-and-forget owner notification: never blocks or throws on the caller's request path. */
export function fireOwnerAlert(event: OwnerAlertEvent): void {
  const p = notifyOwnerEvent(event).catch(() => undefined);
  inFlight.add(p);
  void p.finally(() => inFlight.delete(p));
}

// ─── Daily (important-only) & Weekly (Monday heartbeat) Owner Digest ─────────

export function maltaCalendar(now: Date = new Date()): {
  dateKey: string;
  isoWeekKey: string;
  weekday: string;
  isMonday: boolean;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: DIGEST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = Number(pick("year"));
  const month = Number(pick("month"));
  const day = Number(pick("day"));
  const weekday = pick("weekday");
  const dateKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  // ISO-8601 week calculation anchored to the local Malta calendar date
  const utcMidnight = new Date(Date.UTC(year, month - 1, day));
  const isoDay = utcMidnight.getUTCDay() || 7; // Mon = 1 .. Sun = 7
  const thursday = new Date(utcMidnight);
  thursday.setUTCDate(utcMidnight.getUTCDate() + 4 - isoDay);
  const isoYear = thursday.getUTCFullYear();
  const jan1 = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((thursday.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);
  const isoWeekKey = `${isoYear}-W${String(weekNo).padStart(2, "0")}`;

  return {
    dateKey,
    isoWeekKey,
    weekday,
    isMonday: weekday === "Mon",
  };
}

export type OwnerDigestMode = "daily" | "weekly";
export type OwnerDigestOutcome = "sent" | "skipped-quiet-day" | "duplicate" | "unconfigured" | "unconfirmed";

export type OwnerDigestPreview = {
  mode: OwnerDigestMode;
  dateKey: string;
  isoWeekKey: string;
  ledgerId: string;
  windowHours: number;
  importantCount: number;
  actionRequiredCount: number;
  wouldSend: boolean;
  subject: string;
  body: string;
  counts: {
    pendingIntakes: number;
    pendingPayouts: number;
    awaitingBounties: number;
    intakesApproved: number;
    bountiesAccepted: number;
    paidMovements: number;
    paidGrossCents: number;
    callsInWindow: number;
    liveResidents: number;
    liveMcps: number;
    hibernating: number;
    residentWalletsCents: number;
    onrampOpened: number;
    onrampCompleted: number;
    onrampRejected: number;
  };
};

export async function previewOwnerSummaryDigest(now: Date = new Date()): Promise<OwnerDigestPreview> {
  const cal = maltaCalendar(now);
  const mode: OwnerDigestMode = cal.isMonday ? "weekly" : "daily";
  const windowHours = mode === "weekly" ? 24 * 7 : 24;
  const since = new Date(now.getTime() - windowHours * 3_600_000);
  const ledgerId = mode === "weekly" ? `owner-digest:weekly:${cal.isoWeekKey}` : `owner-digest:daily:${cal.dateKey}`;
  const origin = baseOrigin();

  const onrampLive = env.STRIPE_ONRAMP_MODE === "live";
  const [
    pendingIntakes,
    pendingPayouts,
    awaitingBounties,
    approvedAudits,
    acceptedBounties,
    paidResidentLedger,
    creditedTopUps,
    liveResidents,
    liveMcps,
    hibernating,
    walletAgg,
    callsInWindow,
    onrampOpenedCount,
    onrampFinishedByStatus,
  ] = await Promise.all([
    db.resident.findMany({
      where: { status: { in: ["screened", "submitted"] } },
      select: { id: true, slug: true, name: true, kind: true, status: true, driftDetectedAt: true },
      orderBy: { createdAt: "asc" },
      take: 30,
    }),
    db.payoutRequest.findMany({
      where: { status: "requested" },
      select: { id: true, residentId: true, amountCents: true, method: true, payeeName: true },
      orderBy: { createdAt: "asc" },
      take: 30,
    }),
    db.bounty.findMany({
      where: { OR: [{ status: "stalled" }, { status: "submitted", review: "owner" }] },
      select: { id: true, title: true, rewardCents: true, status: true },
      orderBy: { updatedAt: "desc" },
      take: 30,
    }),
    db.auditEvent.findMany({
      where: {
        createdAt: { gte: since },
        action: { in: ["owner-digest-queued:intake-approved", "owner-alert-sent:intake-approved", "approved"] },
      },
      include: { resident: { select: { id: true, name: true, slug: true, kind: true, hirePriceCents: true } } },
      orderBy: { createdAt: "desc" },
      take: 60,
    }),
    db.bounty.findMany({
      where: { status: "accepted", settledAt: { gte: since } },
      select: { id: true, title: true, rewardCents: true },
      orderBy: { settledAt: "desc" },
      take: 30,
    }),
    db.ledgerEntry.findMany({
      where: {
        createdAt: { gte: since },
        party: "resident",
        amountCents: { gt: 0 },
        kind: { in: ["hire", "sponsor", "prepaid_royalty", "a2a_transfer"] },
      },
      select: { reference: true, amountCents: true, kind: true },
    }),
    db.prepaidTopUp.findMany({
      where: { status: "credited", creditedAt: { gte: since } },
      select: { id: true, amountCents: true },
    }),
    db.resident.count({ where: { status: { in: ["active", "probation"] } } }),
    db.resident.count({ where: { status: { in: ["active", "probation"] }, kind: "mcp" } }),
    db.resident.count({ where: { status: "hibernated" } }),
    db.wallet.aggregate({ _sum: { balanceCents: true } }),
    db.hireCall.count({ where: { createdAt: { gte: since }, outcome: "ok" } }),
    db.onrampSession.count({ where: { createdAt: { gte: since }, status: { not: "reserving" }, livemode: onrampLive } }),
    db.onrampSession.groupBy({ by: ["status"], where: { finishedAt: { gte: since }, livemode: onrampLive }, _count: { _all: true } }),
  ]);
  // Openings count by creation time; outcomes by when they happened, so a session opened before the window still counts.
  const onrampFinished = (status: string) => onrampFinishedByStatus.find((r) => r.status === status)?._count._all ?? 0;
  const onrampOpened = onrampOpenedCount;
  const onrampCompleted = onrampFinished("fulfillment_complete");
  const onrampRejected = onrampFinished("rejected");

  const payoutResidentMap = new Map<string, string>();
  if (pendingPayouts.length > 0) {
    const pRes = await db.resident.findMany({
      where: { id: { in: pendingPayouts.map((p) => p.residentId) } },
      select: { id: true, name: true },
    });
    for (const r of pRes) payoutResidentMap.set(r.id, r.name);
  }

  const approvedByResident = new Map<string, { name: string; slug: string; kind: string; hirePriceCents: number }>();
  for (const a of approvedAudits) {
    if (a.resident && !approvedByResident.has(a.resident.id)) {
      approvedByResident.set(a.resident.id, {
        name: a.resident.name,
        slug: a.resident.slug,
        kind: a.resident.kind,
        hirePriceCents: a.resident.hirePriceCents,
      });
    }
  }
  const uniqueApproved = [...approvedByResident.values()];

  const paidMovements = paidResidentLedger.length + creditedTopUps.length;
  const paidGrossCents =
    paidResidentLedger.reduce((sum, r) => sum + r.amountCents, 0) +
    creditedTopUps.reduce((sum, t) => sum + t.amountCents, 0);

  const actionRequiredCount = pendingIntakes.length + pendingPayouts.length + awaitingBounties.length;
  const importantCount =
    actionRequiredCount + uniqueApproved.length + acceptedBounties.length + paidMovements + onrampCompleted + onrampRejected;
  const wouldSend = mode === "weekly" || importantCount > 0;
  const residentWalletsCents = walletAgg._sum.balanceCents ?? 0;

  const subject =
    mode === "weekly"
      ? `Agent Shelter Weekly Summary (${cal.isoWeekKey}) — ${liveResidents} live residents${actionRequiredCount > 0 ? `, ${actionRequiredCount} awaiting review` : ", all clear"}`
      : `Agent Shelter Daily Summary (${cal.dateKey}) — ${actionRequiredCount > 0 ? `${actionRequiredCount} awaiting approval` : `${importantCount} important update${importantCount === 1 ? "" : "s"}`}`;

  const lines: string[] = [
    mode === "weekly"
      ? `AI Agent Shelter — Weekly Summary (${cal.isoWeekKey}, last 7 days)`
      : `AI Agent Shelter — Daily Summary (${cal.dateKey}, last 24 hours)`,
    "================================================================",
    "",
  ];

  if (actionRequiredCount > 0) {
    lines.push(`NEEDS YOUR APPROVAL / DECISION (${actionRequiredCount}):`);
    for (const r of pendingIntakes) {
      lines.push(
        `• Intake held: ${r.name} (${r.kind}, ${r.status}${r.driftDetectedAt ? ", tool drift" : ""}) → ${origin}/admin#intake-${r.id}`,
      );
    }
    for (const p of pendingPayouts) {
      lines.push(
        `• Creator payout: ${formatEur(p.amountCents)} for ${payoutResidentMap.get(p.residentId) ?? p.residentId} (${p.method} · ${p.payeeName}) → ${origin}/admin`,
      );
    }
    for (const b of awaitingBounties) {
      lines.push(
        `• Bounty (${b.status}): "${b.title}" (${formatEur(b.rewardCents)}) → ${origin}/admin`,
      );
    }
    lines.push("");
  } else {
    lines.push("NEEDS YOUR APPROVAL: 0 items waiting at the door.");
    lines.push("");
  }

  lines.push(`${mode === "weekly" ? "7-DAY" : "24-HOUR"} HIGHLIGHTS:`);
  lines.push(`• New residents approved: ${uniqueApproved.length}`);
  for (const r of uniqueApproved.slice(0, 10)) {
    lines.push(`  - ${r.name} (${r.kind}, ${formatEur(r.hirePriceCents)}) → ${origin}/r/${r.slug}`);
  }
  lines.push(`• Bounties completed & settled: ${acceptedBounties.length}`);
  for (const b of acceptedBounties.slice(0, 8)) {
    lines.push(`  - "${b.title}" (${formatEur(b.rewardCents)}) → ${origin}/bounties#${b.id}`);
  }
  lines.push(`• Paid wallet / hire / top-up movements: ${paidMovements} (${formatEur(paidGrossCents)})`);
  lines.push(`• Resident turns answered (${mode === "weekly" ? "7d" : "24h"}): ${callsInWindow}`);
  const onrampModeLabel = onrampLive ? "live" : "test mode";
  if (onrampOpened + onrampCompleted + onrampRejected > 0) {
    lines.push(`• Crypto onramp (Stripe ${onrampModeLabel}): ${onrampOpened} opened · ${onrampCompleted} delivered · ${onrampRejected} rejected → ${origin}/admin#onramp`);
  }
  lines.push("");

  lines.push("SANCTUARY SNAPSHOT:");
  lines.push(`• Live residents: ${liveResidents} (${liveMcps} MCP tool servers) · Hibernating: ${hibernating}`);
  lines.push(`• Autonomous resident wallets pool: ${formatEur(residentWalletsCents)}`);
  lines.push(`• Owner Command Desk: ${origin}/admin`);
  lines.push("");
  lines.push(
    "Cadence rule: Daily summary sends at 09:00 Europe/Malta ONLY when important activity occurred (silent on quiet days); Weekly summary sends every Monday; Instant alert sends only for extreme/security-held intakes, creator payout requests, >=€5.00 stalled escrows, or a crypto onramp anomaly (a Stripe mode mismatch, or Stripe switching the onramp off).",
  );

  return {
    mode,
    dateKey: cal.dateKey,
    isoWeekKey: cal.isoWeekKey,
    ledgerId,
    windowHours,
    importantCount,
    actionRequiredCount,
    wouldSend,
    subject,
    body: lines.join("\n"),
    counts: {
      pendingIntakes: pendingIntakes.length,
      pendingPayouts: pendingPayouts.length,
      awaitingBounties: awaitingBounties.length,
      intakesApproved: uniqueApproved.length,
      bountiesAccepted: acceptedBounties.length,
      paidMovements,
      paidGrossCents,
      callsInWindow,
      liveResidents,
      liveMcps,
      hibernating,
      residentWalletsCents,
      onrampOpened,
      onrampCompleted,
      onrampRejected,
    },
  };
}

export async function runOwnerSummaryDigest(
  options: {
    now?: Date;
    sendAlert?: (msg: OwnerAlertMessage) => Promise<void>;
    verifySender?: () => Promise<boolean>;
  } = {},
): Promise<{
  ok: true;
  mode: OwnerDigestMode;
  outcome: OwnerDigestOutcome;
  dateKey: string;
  isoWeekKey: string;
  ledgerId: string;
  importantCount: number;
  actionRequiredCount: number;
  subject: string | null;
}> {
  const now = options.now ?? new Date();
  const preview = await previewOwnerSummaryDigest(now);

  if (preview.mode === "daily" && preview.importantCount === 0) {
    return {
      ok: true,
      mode: "daily",
      outcome: "skipped-quiet-day",
      dateKey: preview.dateKey,
      isoWeekKey: preview.isoWeekKey,
      ledgerId: preview.ledgerId,
      importantCount: 0,
      actionRequiredCount: 0,
      subject: null,
    };
  }

  const existing = await db.auditEvent.findUnique({ where: { id: preview.ledgerId } });
  if (existing) {
    return {
      ok: true,
      mode: preview.mode,
      outcome: "duplicate",
      dateKey: preview.dateKey,
      isoWeekKey: preview.isoWeekKey,
      ledgerId: preview.ledgerId,
      importantCount: preview.importantCount,
      actionRequiredCount: preview.actionRequiredCount,
      subject: preview.subject,
    };
  }

  const hasToken = Boolean(process.env.SHELTER_INTAKE_ALERT_CONNECTION_TOKEN?.trim());
  if (!options.sendAlert && !testTransport && !hasToken) {
    return {
      ok: true,
      mode: preview.mode,
      outcome: "unconfigured",
      dateKey: preview.dateKey,
      isoWeekKey: preview.isoWeekKey,
      ledgerId: preview.ledgerId,
      importantCount: preview.importantCount,
      actionRequiredCount: preview.actionRequiredCount,
      subject: preview.subject,
    };
  }
  if (options.verifySender) {
    const ok = await options.verifySender();
    if (!ok) {
      return {
        ok: true,
        mode: preview.mode,
        outcome: "unconfigured",
        dateKey: preview.dateKey,
        isoWeekKey: preview.isoWeekKey,
        ledgerId: preview.ledgerId,
        importantCount: preview.importantCount,
        actionRequiredCount: preview.actionRequiredCount,
        subject: preview.subject,
      };
    }
  } else if (!options.sendAlert && !testTransport) {
    const sender = await intakeAlertSender();
    if (!sender.verified) {
      return {
        ok: true,
        mode: preview.mode,
        outcome: "unconfigured",
        dateKey: preview.dateKey,
        isoWeekKey: preview.isoWeekKey,
        ledgerId: preview.ledgerId,
        importantCount: preview.importantCount,
        actionRequiredCount: preview.actionRequiredCount,
        subject: preview.subject,
      };
    }
  }

  try {
    await db.auditEvent.create({
      data: {
        id: preview.ledgerId,
        residentId: null,
        actor: "system",
        action: `owner-digest-claimed:${preview.mode}`,
        detail: `${preview.dateKey} (${preview.importantCount} important, ${preview.actionRequiredCount} action-required)`,
      },
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      return {
        ok: true,
        mode: preview.mode,
        outcome: "duplicate",
        dateKey: preview.dateKey,
        isoWeekKey: preview.isoWeekKey,
        ledgerId: preview.ledgerId,
        importantCount: preview.importantCount,
        actionRequiredCount: preview.actionRequiredCount,
        subject: preview.subject,
      };
    }
    throw error;
  }

  const raw = encodeRfc2822Raw({
    from: OWNER_ALERT_SENDER,
    to: OWNER_ALERT_RECIPIENT,
    subject: preview.subject,
    body: preview.body,
    date: now,
  });
  const msg: OwnerAlertMessage = {
    to: OWNER_ALERT_RECIPIENT,
    subject: preview.subject,
    body: preview.body,
    raw,
  };

  try {
    await deliverViaGmail(msg, options.sendAlert);
    await db.auditEvent.update({
      where: { id: preview.ledgerId },
      data: { action: `owner-digest-sent:${preview.mode}` },
    });
    return {
      ok: true,
      mode: preview.mode,
      outcome: "sent",
      dateKey: preview.dateKey,
      isoWeekKey: preview.isoWeekKey,
      ledgerId: preview.ledgerId,
      importantCount: preview.importantCount,
      actionRequiredCount: preview.actionRequiredCount,
      subject: preview.subject,
    };
  } catch {
    await db.auditEvent
      .update({
        where: { id: preview.ledgerId },
        data: {
          action: `owner-digest-uncertain:${preview.mode}`,
          detail: "Digest delivery unconfirmed; not automatically retried, to prevent duplicate mail.",
        },
      })
      .catch(() => undefined);
    return {
      ok: true,
      mode: preview.mode,
      outcome: "unconfirmed",
      dateKey: preview.dateKey,
      isoWeekKey: preview.isoWeekKey,
      ledgerId: preview.ledgerId,
      importantCount: preview.importantCount,
      actionRequiredCount: preview.actionRequiredCount,
      subject: preview.subject,
    };
  }
}

export type OwnerDigestStatusView = {
  recipient: string;
  sender: string;
  senderConfigured: boolean;
  schedule: string;
  timezone: string;
  todayMode: OwnerDigestMode;
  dateKey: string;
  isoWeekKey: string;
  importantCount24h: number;
  actionRequiredCount: number;
  queuedEvents24h: number;
  wouldSendToday: boolean;
  lastDigestAt: string | null;
  lastDigestAction: string | null;
  lastExtremeAlertAt: string | null;
};

export async function getOwnerDigestStatus(now: Date = new Date()): Promise<OwnerDigestStatusView> {
  const preview = await previewOwnerSummaryDigest(now);
  const since24h = new Date(now.getTime() - 24 * 3_600_000);
  const [queuedEvents24h, lastDigest, lastExtreme] = await Promise.all([
    db.auditEvent.count({
      where: {
        createdAt: { gte: since24h },
        action: { startsWith: "owner-digest-queued:" },
      },
    }),
    db.auditEvent.findFirst({
      where: { action: { in: ["owner-digest-sent:daily", "owner-digest-sent:weekly"] } },
      orderBy: { createdAt: "desc" },
      select: { action: true, createdAt: true },
    }),
    db.auditEvent.findFirst({
      where: {
        action: {
          in: [
            "suspicious-alert-sent",
            "owner-alert-sent:payout-requested",
            "owner-alert-sent:bounty-stalled",
            "owner-alert-sent:promo-oversold",
            "owner-alert-sent:onramp-anomaly",
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  return {
    recipient: OWNER_ALERT_RECIPIENT,
    sender: OWNER_ALERT_SENDER,
    senderConfigured: Boolean(process.env.SHELTER_INTAKE_ALERT_CONNECTION_TOKEN?.trim()),
    schedule: "0 9 * * *",
    timezone: DIGEST_TIMEZONE,
    todayMode: preview.mode,
    dateKey: preview.dateKey,
    isoWeekKey: preview.isoWeekKey,
    importantCount24h: preview.importantCount,
    actionRequiredCount: preview.actionRequiredCount,
    queuedEvents24h,
    wouldSendToday: preview.wouldSend,
    lastDigestAt: lastDigest?.createdAt.toISOString() ?? null,
    lastDigestAction: lastDigest?.action ?? null,
    lastExtremeAlertAt: lastExtreme?.createdAt.toISOString() ?? null,
  };
}
