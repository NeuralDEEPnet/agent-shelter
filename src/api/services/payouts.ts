import crypto from "node:crypto";
import { z } from "zod";
import { db } from "@/api/db";
import { fireOwnerAlert } from "@/api/services/alerts";
import { recordPayout } from "@/api/services/ledger";
import { audit } from "@/api/services/shelter";
import { env } from "@/lib/env";

/**
 * The creator's side of the 70/20/10 split.
 *
 * Whoever surrenders a resident is handed a claim token, once. With it they can read what their resident
 * has done and what the ledger owes them, and ask for it to be paid out. The shelter holds no payment
 * rail for sending money: the owner makes the transfer and marks the request paid, which writes the
 * ledger's payout row in the same step. Nothing here moves money by itself.
 */

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** A new claim token for a resident. Replaces any earlier one; only its hash is kept. */
export async function issueClaimToken(residentId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("base64url");
  await db.resident.update({ where: { id: residentId }, data: { claimTokenHash: hash(token) } });
  return token;
}

async function claimed(slug: string, token: string) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const r = await db.resident.findUnique({ where: { slug } });
  if (!r?.claimTokenHash) return null;
  const given = Buffer.from(hash(token));
  const kept = Buffer.from(r.claimTokenHash);
  return given.length === kept.length && crypto.timingSafeEqual(given, kept) ? r : null;
}

/** What the ledger owes this resident's creator: every creator row, payouts included (they are negative). */
export async function creatorOwedCents(residentId: string): Promise<number> {
  const sum = await db.ledgerEntry.aggregate({ where: { residentId, party: "creator" }, _sum: { amountCents: true } });
  return sum._sum.amountCents ?? 0;
}

export type ClaimView = {
  slug: string;
  name: string;
  status: string;
  statusNote: string | null;
  generation: number;
  freeCalls: number;
  paidCalls: number;
  creatorSharePct: number;
  owedCents: number;
  paidOutCents: number;
  payoutMinimumCents: number;
  canRequestPayout: boolean;
  requests: { id: string; amountCents: number; method: string; status: string; note: string | null; at: string; settledAt: string | null }[];
};

/** The creator's view of their resident. Null when the slug and token do not belong together — one answer for every way of being wrong. */
export async function claimView(slug: string, token: string): Promise<ClaimView | null> {
  const r = await claimed(slug, token);
  if (!r) return null;
  const [owedCents, paid, requests] = await Promise.all([
    creatorOwedCents(r.id),
    db.ledgerEntry.aggregate({ where: { residentId: r.id, party: "creator", kind: "payout" }, _sum: { amountCents: true } }),
    db.payoutRequest.findMany({ where: { residentId: r.id }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const open = requests.some((q) => q.status === "requested");
  return {
    slug: r.slug,
    name: r.name,
    status: r.status,
    statusNote: r.statusNote,
    generation: r.generation,
    freeCalls: r.freeCalls,
    paidCalls: r.paidCalls,
    creatorSharePct: r.creatorSharePct,
    owedCents,
    paidOutCents: -(paid._sum.amountCents ?? 0),
    payoutMinimumCents: env.SHELTER_PAYOUT_MIN_CENTS,
    canRequestPayout: !open && owedCents >= env.SHELTER_PAYOUT_MIN_CENTS,
    // Where the money goes is never read back, not even to the one who wrote it.
    requests: requests.map((q) => ({ id: q.id, amountCents: q.amountCents, method: q.method, status: q.status, note: q.note, at: q.createdAt.toISOString(), settledAt: q.settledAt?.toISOString() ?? null })),
  };
}

const requestSchema = z.object({
  method: z.enum(["bank", "paypal", "other"]),
  payeeName: z.string().trim().min(2).max(120),
  destination: z.string().trim().min(5).max(300),
});

export type PayoutRequestOutcome =
  | { ok: true; requestId: string; amountCents: number }
  | { ok: false; reason: "not-found" | "invalid" | "below-minimum" | "already-requested"; detail: string };

/** Ask for everything owed. One open request per resident; the amount is the ledger's, never the caller's. */
export async function requestPayout(slug: string, token: string, raw: unknown): Promise<PayoutRequestOutcome> {
  const r = await claimed(slug, token);
  if (!r) return { ok: false, reason: "not-found", detail: "No resident with that slug and claim token." };
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid", detail: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
  const out = await db.$transaction(async (tx) => {
    // The write comes first, so two requests at once cannot both find the field empty.
    const row = await tx.payoutRequest.create({ data: { residentId: r.id, amountCents: 0, ...parsed.data } });
    const refuse = async (reason: "below-minimum" | "already-requested", detail: string): Promise<PayoutRequestOutcome> => {
      await tx.payoutRequest.delete({ where: { id: row.id } });
      return { ok: false, reason, detail };
    };
    if (await tx.payoutRequest.count({ where: { residentId: r.id, status: "requested", id: { not: row.id } } })) return refuse("already-requested", "A payout request for this resident is already waiting for the owner.");
    const owed = (await tx.ledgerEntry.aggregate({ where: { residentId: r.id, party: "creator" }, _sum: { amountCents: true } }))._sum.amountCents ?? 0;
    if (owed < env.SHELTER_PAYOUT_MIN_CENTS) return refuse("below-minimum", `The creator share stands at ${owed} cents; a payout can be asked for from ${env.SHELTER_PAYOUT_MIN_CENTS}.`);
    await tx.payoutRequest.update({ where: { id: row.id }, data: { amountCents: owed } });
    await tx.auditEvent.create({ data: { residentId: r.id, actor: "agent", action: "payout-requested", detail: `${owed}c by ${parsed.data.method}` } });
    return { ok: true as const, requestId: row.id, amountCents: owed };
  });
  if (out.ok) {
    fireOwnerAlert({
      kind: "payout-requested",
      dedupeKey: out.requestId,
      requestId: out.requestId,
      residentId: r.id,
      slug: r.slug,
      name: r.name,
      amountCents: out.amountCents,
      method: parsed.data.method,
      payeeName: parsed.data.payeeName,
    });
  }
  return out;
}

export type OpenPayoutRequestView = {
  id: string;
  residentId: string;
  amountCents: number;
  method: string;
  destination: string;
  payeeName: string;
  status: string;
  note: string | null;
  createdAt: string;
  settledAt: null;
  resident: { id: string; slug: string; name: string; creatorName: string; creatorContact: string } | null;
  owedNowCents: number;
};

/** Owner: the requests waiting, with where to send the money. */
export async function openPayoutRequests(): Promise<OpenPayoutRequestView[]> {
  const rows = await db.payoutRequest.findMany({ where: { status: "requested" }, orderBy: { createdAt: "asc" }, take: 100 });
  const residents = await db.resident.findMany({ where: { id: { in: rows.map((q) => q.residentId) } }, select: { id: true, slug: true, name: true, creatorName: true, creatorContact: true } });
  const by = new Map(residents.map((x) => [x.id, x]));
  return Promise.all(rows.map(async (q) => ({ id: q.id, residentId: q.residentId, amountCents: q.amountCents, method: q.method, destination: q.destination, payeeName: q.payeeName, status: q.status, note: q.note, createdAt: q.createdAt.toISOString(), settledAt: null, resident: by.get(q.residentId) ?? null, owedNowCents: await creatorOwedCents(q.residentId) })));
}

/** Owner: the transfer was made (write the ledger's payout row and close the request), or it will not be. */
export async function settlePayoutRequest(requestId: string, decision: "paid" | "declined", note?: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  const q = await db.payoutRequest.findUnique({ where: { id: requestId } });
  if (!q || q.status !== "requested") return { ok: false, detail: "No open payout request with that id." };
  const text = note?.trim().slice(0, 240) || null;
  if (decision === "paid") {
    // Never more than the ledger owes now, whatever was asked then.
    const owed = await creatorOwedCents(q.residentId);
    if (owed < q.amountCents) return { ok: false, detail: `The ledger now owes ${owed} cents, less than the ${q.amountCents} asked for. Decline this request; the creator can ask again.` };
    const out = await recordPayout({ residentId: q.residentId, party: "creator", amountCents: q.amountCents, note: text ?? `Payout request ${q.id} (${q.method})`, reference: `payout:request:${q.id}` });
    if (out.outcome === "invalid") return { ok: false, detail: "The amount is not payable." };
  }
  await db.payoutRequest.update({ where: { id: q.id }, data: { status: decision, note: text, settledAt: new Date() } });
  await audit({ residentId: q.residentId, actor: "owner", action: decision === "paid" ? "payout" : "payout-declined", detail: `creator ${q.amountCents}c — request ${q.id}` });
  return { ok: true };
}
