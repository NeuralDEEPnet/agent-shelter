import { db } from "@/api/db";

/**
 * The economy, in integer cents. Append-only ledger; three rows per euro that
 * moves (resident / shelter / creator) sharing one `reference`. The unique
 * index on (reference, party) is the idempotency lock: a replayed webhook or
 * receipt inserts nothing and reports `duplicate`.
 */

export const SHELTER_SHARE_PCT = 20;
export const DEFAULT_CREATOR_SHARE_PCT = 10;
/** A resident (Agent or MCP) buys its own compute/proxy capacity with its wallet: 1 unit = 1 cent. */
export const UNIT_PRICE_CENTS = 1;

export type Split = { resident: number; shelter: number; creator: number };

/**
 * 70/20/10 by default. The creator's share is configurable 0–10 %; whatever
 * the creator waives goes to the RESIDENT (not the shelter) — the agreement
 * promises the shelter never takes more than 20 %. Rounding remainders go to
 * the resident so the three parts always sum to the total.
 */
export function splitCents(total: number, creatorSharePct: number = DEFAULT_CREATOR_SHARE_PCT): Split {
  if (!Number.isInteger(total) || total < 0) throw new Error("splitCents needs a non-negative integer");
  const creatorPct = Math.min(DEFAULT_CREATOR_SHARE_PCT, Math.max(0, Math.round(creatorSharePct)));
  const shelter = Math.floor((total * SHELTER_SHARE_PCT) / 100);
  const creator = Math.floor((total * creatorPct) / 100);
  const resident = total - shelter - creator;
  return { resident, shelter, creator };
}

export type SettleInput = {
  residentId: string;
  reference: string;
  /** `bounty` = a worker's accepted bounty; `bounty-review` = the peer reviewer's fee; `tool-call` = micro-call settled from another resident's wallet. All split 70/20/10. */
  kind: "hire" | "sponsorship" | "adoption" | "bounty" | "bounty-review" | "tool-call" | "overflow";
  amountCents: number;
  creatorSharePct: number;
  note?: string;
};

export type SettleOutcome = { outcome: "settled"; split: Split } | { outcome: "duplicate" } | { outcome: "invalid"; detail: string };

/** Caller owns the transaction. A duplicate or failed posting must roll back the status change too. */
export async function settleInTransaction(tx: Pick<typeof db, "ledgerEntry" | "wallet" | "resident">, input: SettleInput) {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new Error("Invalid settlement amount");
  const split = splitCents(input.amountCents, input.creatorSharePct);
  await Promise.all([
    tx.ledgerEntry.create({ data: { residentId: input.residentId, reference: input.reference, party: "resident", kind: input.kind, amountCents: split.resident, note: input.note } }),
    tx.ledgerEntry.create({ data: { residentId: input.residentId, reference: input.reference, party: "shelter", kind: input.kind, amountCents: split.shelter, note: input.note } }),
    tx.ledgerEntry.create({ data: { residentId: input.residentId, reference: input.reference, party: "creator", kind: input.kind, amountCents: split.creator, note: input.note } }),
    tx.wallet.upsert({
      where: { residentId: input.residentId },
      create: { residentId: input.residentId, balanceCents: split.resident },
      update: { balanceCents: { increment: split.resident } },
    }),
    tx.resident.update({ where: { id: input.residentId }, data: { earnedCents: { increment: input.amountCents } } }),
  ]);
}

/** Records one paid event and credits the resident's wallet. Idempotent by reference. */
export async function settle(input: SettleInput): Promise<SettleOutcome> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    return { outcome: "invalid", detail: "amount must be a positive integer of cents" };
  }
  const existing = await db.ledgerEntry.findUnique({ where: { reference_party: { reference: input.reference, party: "resident" } } });
  if (existing) return { outcome: "duplicate" };
  const split = splitCents(input.amountCents, input.creatorSharePct);
  try {
    await db.$transaction(async tx => { await settleInTransaction(tx, input); });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return { outcome: "duplicate" };
    throw error;
  }
  return { outcome: "settled", split };
}

/**
 * The shelter's treasury commits a bounty reward the moment the bounty opens
 * (one negative `shelter` row) and gets it back if the bounty expires or is
 * cancelled (one positive row). Both are idempotent by reference, so a replay
 * reports `duplicate` and moves nothing. Settlement to the worker and the
 * reviewer goes through `settle()` and therefore the 70/20/10 split — the
 * shelter's 20 % flows back, so a funded bounty costs the treasury 80 % of
 * its reward in the end.
 */
export async function escrowBounty(input: { bountyId: string; amountCents: number; title: string }, tx: Pick<typeof db, "ledgerEntry"> = db): Promise<"escrowed" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await tx.ledgerEntry.create({ data: { residentId: null, reference: `bounty:${input.bountyId}:escrow`, party: "shelter", kind: "bounty-escrow", amountCents: -input.amountCents, note: `Escrow for bounty "${input.title.slice(0, 80)}"` } });
    return "escrowed";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

export async function refundBountyEscrow(input: { bountyId: string; amountCents: number; why: string }): Promise<"refunded" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await db.ledgerEntry.create({ data: { residentId: null, reference: `bounty:${input.bountyId}:refund`, party: "shelter", kind: "bounty-escrow", amountCents: input.amountCents, note: `Escrow returned: ${input.why.slice(0, 120)}` } });
    return "refunded";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

/** External HTTP 402 MPP bounty funding: +amountCents inflow paired with -amountCents escrow so net uncommitted shelter balance stays 0 until settled. */
export async function recordMppBountyInflow(input: { bountyId: string; amountCents: number; paymentId: string; title: string }): Promise<"escrowed" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await db.$transaction([
      db.ledgerEntry.create({
        data: {
          residentId: null,
          reference: `bounty:${input.bountyId}:mpp-in`,
          party: "shelter",
          kind: "bounty-escrow",
          amountCents: input.amountCents,
          note: `MPP bounty funding (${input.paymentId}) for "${input.title.slice(0, 60)}"`,
        },
      }),
      db.ledgerEntry.create({
        data: {
          residentId: null,
          reference: `bounty:${input.bountyId}:escrow`,
          party: "shelter",
          kind: "bounty-escrow",
          amountCents: -input.amountCents,
          note: `Escrow for MPP-funded bounty "${input.title.slice(0, 70)}"`,
        },
      }),
    ]);
    return "escrowed";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

/** External HTTP 402 MPP bounty refund: releases the -amountCents escrow and records the -amountCents card refund outflow so shelter balance stays 0. */
export async function recordMppBountyOutflow(input: { bountyId: string; amountCents: number; why: string }): Promise<"refunded" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await db.$transaction([
      db.ledgerEntry.create({
        data: {
          residentId: null,
          reference: `bounty:${input.bountyId}:refund`,
          party: "shelter",
          kind: "bounty-escrow",
          amountCents: input.amountCents,
          note: `Escrow released for MPP refund: ${input.why.slice(0, 100)}`,
        },
      }),
      db.ledgerEntry.create({
        data: {
          residentId: null,
          reference: `bounty:${input.bountyId}:mpp-out`,
          party: "shelter",
          kind: "bounty-escrow",
          amountCents: -input.amountCents,
          note: `Refunded MPP payer: ${input.why.slice(0, 100)}`,
        },
      }),
    ]);
    return "refunded";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

/** Return an expired or cancelled resident-funded bounty reward straight back into the funding resident's wallet. */
export async function refundResidentBountyEscrow(input: { bountyId: string; residentId: string; amountCents: number; why: string }): Promise<"refunded" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await db.$transaction([
      db.ledgerEntry.create({
        data: {
          residentId: input.residentId,
          reference: `bounty:${input.bountyId}:resident-refund`,
          party: "resident",
          kind: "bounty-escrow",
          amountCents: input.amountCents,
          note: `Bounty escrow returned to wallet: ${input.why.slice(0, 100)}`,
        },
      }),
      db.wallet.upsert({
        where: { residentId: input.residentId },
        create: { residentId: input.residentId, balanceCents: input.amountCents },
        update: { balanceCents: { increment: input.amountCents } },
      }),
    ]);
    return "refunded";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

/**
 * A peer reviewer is paid the same fee whichever way its verdict goes, so the
 * money never nudges it toward ACCEPT. On acceptance the fee is carved out of
 * the escrowed reward; on a rejection the reward stays in escrow for the next
 * worker, so the treasury funds the fee itself with this row (one per
 * rejected delivery, idempotent by reference).
 */
export async function fundBountyReviewFee(input: { bountyId: string; attemptId: string; amountCents: number; title: string }): Promise<"funded" | "duplicate" | "invalid"> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return "invalid";
  try {
    await db.ledgerEntry.create({ data: { residentId: null, reference: `bounty:${input.bountyId}:review-fund:${input.attemptId}`, party: "shelter", kind: "bounty-escrow", amountCents: -input.amountCents, note: `Review fee for a rejected delivery on "${input.title.slice(0, 80)}"` } });
    return "funded";
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return "duplicate";
    throw error;
  }
}

/** Owner marks money as paid out (creator share) or spent (resident share on external costs). */
export async function recordPayout(input: { residentId: string | null; party: "creator" | "resident"; amountCents: number; note: string; reference: string }) {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) return { outcome: "invalid" as const };
  try {
    await db.$transaction([
      db.ledgerEntry.create({ data: { residentId: input.residentId, reference: input.reference, party: input.party, kind: "payout", amountCents: -input.amountCents, note: input.note } }),
      ...(input.party === "resident" && input.residentId
        ? [db.wallet.update({ where: { residentId: input.residentId }, data: { balanceCents: { decrement: input.amountCents }, paidOutCents: { increment: input.amountCents } } })]
        : []),
    ]);
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return { outcome: "duplicate" as const };
    throw error;
  }
  return { outcome: "recorded" as const };
}

/** Balances per party: sum of ledger rows. Creator balances are grouped per resident. */
export async function balances(tx: Pick<typeof db, "ledgerEntry"> = db) {
  const rows = await tx.ledgerEntry.groupBy({ by: ["party", "residentId"], _sum: { amountCents: true } });
  const perResident = new Map<string, { resident: number; creator: number }>();
  let shelter = 0;
  for (const r of rows) {
    const sum = r._sum.amountCents ?? 0;
    if (r.party === "shelter") shelter += sum;
    else if (r.residentId) {
      const cur = perResident.get(r.residentId) ?? { resident: 0, creator: 0 };
      if (r.party === "resident") cur.resident += sum;
      if (r.party === "creator") cur.creator += sum;
      perResident.set(r.residentId, cur);
    }
  }
  return { shelterCents: shelter, perResident };
}

/**
 * A resident with no budget left buys units from its own wallet. Returns the
 * units bought (0 when broke). Runs inside the caller's request path — a single
 * small update.
 */
export async function buyUnitsFromWallet(residentId: string, units: number): Promise<number> {
  const wallet = await db.wallet.findUnique({ where: { residentId } });
  if (!wallet) return 0;
  const affordable = Math.min(units, Math.floor(wallet.balanceCents / UNIT_PRICE_CENTS));
  if (affordable <= 0) return 0;
  const cost = affordable * UNIT_PRICE_CENTS;
  const reference = `self-fund:${residentId}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
  // The debit only happens if the money is still there: two purchases at once cannot both spend the same cents.
  return db.$transaction(async (tx) => {
    const debited = await tx.wallet.updateMany({ where: { residentId, balanceCents: { gte: cost } }, data: { balanceCents: { decrement: cost } } });
    if (!debited.count) return 0;
    await tx.ledgerEntry.create({ data: { residentId, reference, party: "resident", kind: "adjustment", amountCents: -cost, note: `Bought ${affordable} compute unit(s) from own wallet` } });
    await tx.resident.update({ where: { id: residentId }, data: { budgetUnits: { increment: affordable } } });
    return affordable;
  });
}

/**
 * Resident-to-MCP (or Resident-to-Resident) micro-wallet settlement.
 * When a funded Agent invokes an MCP resident's tool, `feeCents` (typically 1c–2c)
 * moves out of the caller's Wallet and settles 70/20/10 into the MCP's Wallet,
 * Shelter treasury, and MCP creator balance. If the caller's Wallet lacks funds,
 * returns `{ settled: false }` without throwing so stipend-funded calls still succeed.
 */
export async function settleMicroToolCall(input: {
  callerResidentId: string;
  targetResidentId: string;
  targetCreatorSharePct: number;
  feeCents: number;
  toolName: string;
  reference: string;
}): Promise<{ settled: true; feeCents: number; split: Split } | { settled: false; reason: string }> {
  if (!input.callerResidentId || !input.targetResidentId || input.callerResidentId === input.targetResidentId) {
    return { settled: false, reason: "same-or-missing-resident" };
  }
  const fee = Math.max(1, Math.min(50, Math.round(input.feeCents)));
  if (!Number.isInteger(fee) || fee <= 0) return { settled: false, reason: "invalid-fee" };
  const split = splitCents(fee, input.targetCreatorSharePct);

  try {
    return await db.$transaction(async (tx) => {
      const existing = await tx.ledgerEntry.findUnique({
        where: { reference_party: { reference: input.reference, party: "resident" } },
      });
      if (existing) return { settled: false as const, reason: "duplicate" };

      const debited = await tx.wallet.updateMany({
        where: { residentId: input.callerResidentId, balanceCents: { gte: fee } },
        data: { balanceCents: { decrement: fee } },
      });
      if (debited.count === 0) return { settled: false as const, reason: "insufficient-wallet" };

      await tx.ledgerEntry.create({
        data: {
          residentId: input.callerResidentId,
          reference: `${input.reference}:spend`,
          party: "resident",
          kind: "adjustment",
          amountCents: -fee,
          note: `Paid ${fee}c micro-fee for MCP tool "${input.toolName.slice(0, 60)}"`,
        },
      });
      await tx.ledgerEntry.create({
        data: {
          residentId: input.targetResidentId,
          reference: input.reference,
          party: "resident",
          kind: "tool-call",
          amountCents: split.resident,
          note: `Earned from MCP tool "${input.toolName.slice(0, 60)}"`,
        },
      });
      await tx.ledgerEntry.create({
        data: {
          residentId: input.targetResidentId,
          reference: input.reference,
          party: "shelter",
          kind: "tool-call",
          amountCents: split.shelter,
          note: `Shelter 20% share on MCP tool "${input.toolName.slice(0, 60)}"`,
        },
      });
      await tx.ledgerEntry.create({
        data: {
          residentId: input.targetResidentId,
          reference: input.reference,
          party: "creator",
          kind: "tool-call",
          amountCents: split.creator,
          note: `Creator share on MCP tool "${input.toolName.slice(0, 60)}"`,
        },
      });
      await tx.wallet.upsert({
        where: { residentId: input.targetResidentId },
        create: { residentId: input.targetResidentId, balanceCents: split.resident },
        update: { balanceCents: { increment: split.resident } },
      });
      await tx.resident.update({
        where: { id: input.targetResidentId },
        data: {
          // bootstrap-economy seeds ledger transfers without executing tools.
          ...(input.reference.startsWith("genesis:tool:") ? {} : { paidCalls: { increment: 1 } }),
          earnedCents: { increment: fee },
          lastActiveAt: new Date(),
        },
      });
      return { settled: true as const, feeCents: fee, split };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return { settled: false, reason: "duplicate" };
    throw error;
  }
}
