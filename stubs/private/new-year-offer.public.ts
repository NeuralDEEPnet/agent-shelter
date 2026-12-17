/* eslint-disable @typescript-eslint/no-unused-vars -- placeholder keeps the private module's signatures but ignores the arguments */
/**
 * Public placeholder for open-source clones outside Adaptive.
 * Contains zero proprietary campaign, slot, verification, or bonus-ledger logic.
 */
import type { PrismaClient } from "@/../generated/client";
import type {
  ConfirmNewYearCheckoutOutcome,
  NewYearOfferPublicStatus,
  ReservePromoSplitOutcome,
  StartNewYearCheckoutOutcome,
  WalletBonusSummary,
} from "@/lib/new-year-offer-contract";

type TxClient = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export const NEW_YEAR_CAMPAIGN_ID = "ny2027_10_plus_40" as const;
export const NEW_YEAR_PAID_CENTS = 1_000 as const;
export const NEW_YEAR_BONUS_CENTS = 4_000 as const;
export const NEW_YEAR_TOTAL_VALUE_CENTS = 5_000 as const;
export const NEW_YEAR_MAX_SLOTS = 100 as const;
export const NEW_YEAR_BONUS_DAYS = 30 as const;
export const NEW_YEAR_BONUS_DURATION_MS = 30 * 86_400_000;
export const NEW_YEAR_ELIGIBLE_MAX_PRICE_CENTS = 50 as const;
export const NEW_YEAR_CLOSES_AT_MALTA = "2027-01-07T23:59:59+01:00" as const;
export const NEW_YEAR_CLOSES_AT_UTC_ISO = "2027-01-07T22:59:59.999Z" as const;
export const NEW_YEAR_CLOSES_AT_UTC_MS = Date.parse(NEW_YEAR_CLOSES_AT_UTC_ISO);

export function setPromoClockForTests(..._args: unknown[]): void {}
export function promoNow(..._args: unknown[]): Date {
  return new Date();
}
export function isCampaignClosedAt(..._args: unknown[]): boolean {
  return true;
}
export function isNeuralDeepFirstPartyResident(..._args: unknown[]): boolean {
  return false;
}
export function isEligibleNeuralDeepCall(..._args: unknown[]): boolean {
  return false;
}
export function isEligibleNeuralDeepOffer(..._args: unknown[]): boolean {
  return false;
}
export async function reconcileExpiredPromoReservations(..._args: unknown[]): Promise<{ released: number; autoConfirmed: number }> {
  return { released: 0, autoConfirmed: 0 };
}
export async function expireNewYearCheckoutSessionFromWebhook(..._args: unknown[]): Promise<boolean> {
  return false;
}
export async function getNewYearOfferPublicStatus(opts?: { origin?: string; reconcile?: boolean }): Promise<NewYearOfferPublicStatus> {
  const origin = opts?.origin ?? "https://agent-shelter.example";
  return {
    campaignId: NEW_YEAR_CAMPAIGN_ID,
    title: "New Year 2027 Offer",
    active: false,
    status: "unavailable",
    paidCents: NEW_YEAR_PAID_CENTS,
    bonusCents: NEW_YEAR_BONUS_CENTS,
    totalValueCents: NEW_YEAR_TOTAL_VALUE_CENTS,
    currency: "EUR",
    bonusDurationDays: NEW_YEAR_BONUS_DAYS,
    closesAt: NEW_YEAR_CLOSES_AT_MALTA,
    closesAtUtc: NEW_YEAR_CLOSES_AT_UTC_ISO,
    timezone: "Europe/Malta",
    capacity: { maxSlots: 100, pendingSlots: 0, claimedSlots: 0, usedSlots: 0, remainingSlots: 0 },
    limits: {
      onePerVerifiedCustomer: true,
      onePerWallet: true,
      maxEligibleServicePriceCents: 50,
      bonusTransferable: false,
      bonusCashable: false,
      bonusGeneratesRoyaltiesOrPayouts: false,
    },
    terms: [],
    eligible: { ruleSummary: "Not enabled in public clone.", residents: [], offers: [], excluded: [] },
    urls: {
      statusJson: `${origin}/api/mpp/offers/new-year`,
      checkoutEndpoint: `${origin}/api/mpp/wallet/new-year-topup`,
      walletPage: `${origin}/me#new-year-offer`,
      storefrontPage: `${origin}/market`,
      mcpEndpoint: `${origin}/api/mcp`,
      mcpResource: "shelter://offers/new-year-2027",
    },
  };
}
export async function getWalletBonusSummary(..._args: unknown[]): Promise<WalletBonusSummary> {
  return {
    campaignId: NEW_YEAR_CAMPAIGN_ID,
    hasGrant: false,
    status: "none",
    availableBonusCents: 0,
    heldBonusCents: 0,
    grantedBonusCents: 0,
    spentBonusCents: 0,
    revokedBonusCents: 0,
    expiredBonusCents: 0,
    activatedAt: null,
    expiresAt: null,
    maxEligiblePriceCents: 50,
    claimEligible: false,
    claimIneligibleReason: "Not available in public clone.",
    pendingSlotNumber: null,
    entries: [],
  };
}
export async function startNewYearOfferCheckout(..._args: unknown[]): Promise<StartNewYearCheckoutOutcome> {
  return { ok: false, code: "unconfigured", detail: "Not available in public clone." };
}
export async function confirmNewYearOfferCheckout(..._args: unknown[]): Promise<ConfirmNewYearCheckoutOutcome> {
  return { ok: false, code: "unconfigured", detail: "Not available in public clone." };
}
export async function reverseNewYearOfferPayment(..._args: unknown[]): Promise<boolean> {
  return false;
}
export async function reservePromoAndPaidInTx(
  tx: TxClient,
  input: {
    userId: string;
    totalCents: number;
    eligibleForBonus: boolean;
    reservePaidNote: string;
    reserveBonusNote: string;
    referenceSuffix: string;
  },
): Promise<ReservePromoSplitOutcome> {
  const acct = await tx.prepaidAccount.upsert({
    where: { userId: input.userId },
    create: { userId: input.userId },
    update: {},
  });
  if (acct.frozen) return { ok: false, code: "frozen", detail: "Frozen", balanceCents: acct.balanceCents, availableBonusCents: 0 };
  if (acct.balanceCents < input.totalCents) {
    return { ok: false, code: "insufficient-balance", detail: "Insufficient balance", balanceCents: acct.balanceCents, availableBonusCents: 0 };
  }
  await tx.prepaidAccount.update({
    where: { userId: input.userId },
    data: { balanceCents: { decrement: input.totalCents }, heldCents: { increment: input.totalCents } },
  });
  await tx.prepaidEntry.create({
    data: { userId: input.userId, reference: `reserve-${input.referenceSuffix}`, kind: "reserve", deltaCents: -input.totalCents, note: input.reservePaidNote },
  });
  return { ok: true, grantId: null, bonusCents: 0, paidCents: input.totalCents };
}
export async function attachPromoRedemptionInTx(..._args: unknown[]): Promise<void> {}
export async function settlePromoRedemptionInTx(
  tx: TxClient,
  input: { purchaseKind: "offer" | "question"; targetId: string; userId: string },
): Promise<{ bonusCents: number; paidCents: number; remainingBonusCents: number }> {
  void tx;
  void input;
  return { bonusCents: 0, paidCents: -1, remainingBonusCents: 0 };
}
export async function restorePromoRedemptionInTx(
  tx: TxClient,
  input: {
    purchaseKind: "offer" | "question";
    targetId: string;
    userId: string;
    fallbackTotalCents: number;
    paidRefundRef: string;
    reasonNote: string;
  },
) {
  const a = await tx.prepaidAccount.findUnique({ where: { userId: input.userId } });
  const debtRecovery = Math.min(a?.debtCents ?? 0, input.fallbackTotalCents);
  const restore = input.fallbackTotalCents - debtRecovery;
  const u = await tx.prepaidAccount.update({
    where: { userId: input.userId },
    data: { balanceCents: { increment: restore }, heldCents: { decrement: input.fallbackTotalCents }, debtCents: { decrement: debtRecovery } },
  });
  await tx.prepaidEntry.create({
    data: { userId: input.userId, reference: input.paidRefundRef, kind: "delivery-refund", deltaCents: restore, note: input.reasonNote },
  });
  return { restoredPaidCents: restore, restoredBonusCents: 0, paidBalanceCents: u.balanceCents, availableBonusCents: 0 };
}
export type PromoRedemptionView = {
  status: "held" | "settled" | "restored";
  paidCents: number;
  bonusCents: number;
  restoredBonusCents: number;
};
export async function getPromoRedemptionForTarget(..._args: unknown[]): Promise<PromoRedemptionView | null> {
  return null;
}
