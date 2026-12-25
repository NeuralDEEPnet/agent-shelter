import { refundPayment } from "@neuraldeep/mpp-kit";
import { db } from "@/api/db";
import { stripeClientForRefunds } from "@/api/mppClient";

/**
 * External deposits and escrow already sum to zero. A reversal returns the
 * money to its payer, never to the Shelter's available treasury. The original
 * deposit reference doubles as the durable link to the winning payment.
 */
type FundingTx = Pick<typeof db, "bounty" | "bountyCheckout" | "ledgerEntry" | "prepaidEntry" | "prepaidAccount" | "auditEvent">;

export async function queueCheckoutRefund(tx: FundingTx, id: string, reason: string) {
  await tx.bountyCheckout.update({ where: { id }, data: { status: "refund_pending" } });
  await tx.auditEvent.create({ data: { actor: "system", action: "bounty-refund-pending", detail: `Checkout ${id}: ${reason}` } });
}

// Call after commit. A successful request alone does not establish that the
// refund settled. Replays use the same PaymentIntent and Stripe idempotency key.
export async function requestCheckoutRefund(id: string) {
  const checkout = await db.bountyCheckout.findUnique({ where: { id } });
  if (checkout?.status !== "refund_pending" || !checkout.paymentIntentId) return;
  // Never throws: the bounty is already closed, so a refund that fails is recorded for the owner and retried by the sweep below.
  const result = await refundPayment(stripeClientForRefunds(), checkout.paymentIntentId, `Bounty checkout ${id} reversal`).catch(() => ({ ok: false as const }));
  if (!result.ok) {
    await db.auditEvent.create({ data: { actor: "system", action: "bounty-refund-review", detail: `Checkout ${id} needs manual refund verification.` } });
  }
}

/** Housekeeping: retry card refunds for closed bounties that are still pending (a timeout, a Stripe outage). */
export async function retryPendingCheckoutRefunds(limit = 20): Promise<number> {
  const rows = await db.bountyCheckout.findMany({ where: { status: "refund_pending", paymentIntentId: { not: null } }, select: { id: true }, take: limit, orderBy: { createdAt: "asc" } });
  for (const r of rows) await requestCheckoutRefund(r.id);
  return rows.length;
}

export async function confirmCheckoutRefund(paymentIntentId: string, refundedCents: number) {
  if (!Number.isSafeInteger(refundedCents) || refundedCents <= 0) return false;
  return db.$transaction(async (tx) => {
    const row = await tx.bountyCheckout.findUnique({ where: { paymentIntentId } });
    if (!row || row.amountCents !== refundedCents) return false;
    if (row.status === "reversed") return true;
    if (row.status !== "refund_pending") return false;
    await tx.bountyCheckout.update({ where: { id: row.id }, data: { status: "reversed" } });
    await tx.bounty.updateMany({
      where: { id: row.bountyId, funderPaymentId: `bounty-deposit:${row.id}`, status: { in: ["expired", "cancelled"] } },
      data: { statusNote: "Refund confirmed to the original payment method." },
    });
    await tx.auditEvent.create({ data: { actor: "system", action: "bounty-refunded", detail: `Checkout ${row.id} (${refundedCents} cents)` } });
    return true;
  });
}

/** Close and restore the original wallet, or persist the card refund request,
 * in one transaction. A lost race cannot return an accepted bounty's reward. */
export async function closeExternalBounty(id: string, expected: string, status: "cancelled" | "expired", note: string) {
  const result = await db.$transaction(async (tx) => {
    const closed = await tx.bounty.updateMany({
      where: { id, status: expected, funder: "external" },
      data: { status, closedAt: new Date(), statusNote: note.slice(0, 220) },
    });
    if (!closed.count) return false;
    const b = await tx.bounty.findUniqueOrThrow({ where: { id } });
    // Before the winning reference was stored, a single matching debit or
    // checkout is enough. Never guess between competing legacy deposits.
    const walletRef = `bounty-prepaid:${id}`;
    const debits = await tx.prepaidEntry.findMany({ where: { reference: { startsWith: `bounty-wallet:${id}:` }, kind: "bounty-fund" } });
    const checkouts = await tx.bountyCheckout.findMany({ where: { bountyId: id, status: "funded" } });
    const uniquePayer = debits.length + checkouts.length === 1;
    const debit = debits[0];
    const checkout = checkouts[0];
    let message = "Refund pending owner review.";
    let refundId: string | null = null;
    if (uniquePayer && debit && debit.deltaCents === -b.rewardCents && (!b.funderPaymentId || b.funderPaymentId === walletRef)) {
      const account = await tx.prepaidAccount.findUnique({ where: { userId: debit.userId } });
      if (account) {
        const offset = Math.min(account.debtCents, b.rewardCents);
        const credit = b.rewardCents - offset;
        await tx.prepaidEntry.create({
          data: { reference: `bounty-refund:${id}`, userId: debit.userId, kind: "bounty-refund", deltaCents: credit, note: `Returned ${b.rewardCents} cents, including ${offset} against existing debt.` },
        });
        await tx.prepaidAccount.update({
          where: { userId: debit.userId },
          data: { balanceCents: { increment: credit }, debtCents: { decrement: offset } },
        });
        message = "Refund applied to the original prepaid account.";
      }
    } else if (uniquePayer && checkout && checkout.amountCents === b.rewardCents && (!b.funderPaymentId || b.funderPaymentId === `bounty-deposit:${checkout.id}`)) {
      await queueCheckoutRefund(tx, checkout.id, status);
      refundId = checkout.id;
      message = "Refund pending to the original payment method.";
    }
    await tx.bounty.update({
      where: { id },
      data: { statusNote: `${note.slice(0, 220)} ${message}`, ...(refundId ? { funderPaymentId: `bounty-deposit:${refundId}` } : {}) },
    });
    if (!refundId) {
      await tx.auditEvent.create({
        data: { actor: "system", action: message.startsWith("Refund applied") ? "bounty-refunded" : "bounty-refund-review", detail: `${id} ${message}` },
      });
    }
    return { refundId };
  });
  if (result && result.refundId) await requestCheckoutRefund(result.refundId);
  return Boolean(result);
}
