import crypto from "node:crypto";
import { mcp } from "@adaptive-ai/sdk/server";
import { formatEur } from "@neuraldeep/mpp-kit";
import { db } from "@/api/db";
import { env } from "@/lib/env";

export const OWNER_ALERT_RECIPIENT = "3d@neuraldeep.net";
export const OWNER_ALERT_SENDER = "work@neuraldeep.net";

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
    };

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
    case "intake-held":
      return {
        subject: `Agent Shelter: intake held for review${event.name ? ` — ${event.name}` : ""}`,
        body: [
          `An intake remains held; it was not automatically approved.`,
          "",
          `Resident ID: ${event.residentId}`,
          ...(event.name ? [`Name: ${event.name}${event.slug ? ` (${event.slug})` : ""}`] : []),
          `Screening score: ${event.score ?? "unverified"}`,
          `Hold reasons: ${event.reasons.join(", ")}`,
          "",
          `Open the private owner desk: ${origin}/admin`,
          "",
          `No private prompt, memory, credential or raw suspicious payload is included.`,
        ].join("\n"),
        residentId: event.residentId,
        claimAction: "suspicious-alert-claimed",
        sentAction: "suspicious-alert-sent",
        uncertainAction: "suspicious-alert-delivery-uncertain",
        auditDetail: `intake-held; ${event.reasons.join(",")}`,
      };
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
  }
}

export type AlertSendOutcome = "sent" | "duplicate" | "unconfigured" | "unconfirmed";

export async function notifyOwnerEvent(
  event: OwnerAlertEvent,
  options: {
    sendAlert?: (input: { to: string; subject: string; body: string; raw: string }) => Promise<void>;
    verifySender?: () => Promise<boolean>;
  } = {},
): Promise<AlertSendOutcome> {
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

  const formatted = formatEventEmail(event);
  const id = `owner-alert:${crypto.createHash("sha256").update(`${event.kind}:${event.dedupeKey}`).digest("hex")}`;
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
