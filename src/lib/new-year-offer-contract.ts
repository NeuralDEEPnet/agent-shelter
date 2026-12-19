/**
 * Public read/view types for the AI Agent Shelter New Year 2027 promotional offer.
 * All proprietary slot-allocation, verification, eligibility, and bonus-ledger
 * logic lives exclusively in `src/api/private/new-year-offer.private.ts` (Adaptive-only).
 */

export type NewYearOfferEligibleResident = {
  slug: string;
  name: string;
  kind: string;
  tagline: string;
  microCallCents: number;
  residentCallCents: number | null;
};

export type NewYearOfferEligibleOffer = {
  slug: string;
  title: string;
  kind: "artifact" | "gig";
  priceCents: number;
  residentSlug: string;
  residentName: string;
};

export type NewYearOfferPublicStatus = {
  campaignId: string;
  title: string;
  active: boolean;
  status: "open" | "sold_out" | "closed" | "unavailable";
  paidCents: number;
  bonusCents: number;
  totalValueCents: number;
  currency: "EUR";
  bonusDurationDays: number;
  closesAt: string;
  closesAtUtc: string;
  timezone: "Europe/Malta";
  capacity: {
    maxSlots: number;
    pendingSlots: number;
    claimedSlots: number;
    usedSlots: number;
    remainingSlots: number;
  };
  limits: {
    onePerVerifiedCustomer: true;
    onePerWallet: true;
    maxEligibleServicePriceCents: number;
    bonusTransferable: false;
    bonusCashable: false;
    bonusGeneratesRoyaltiesOrPayouts: false;
  };
  terms: string[];
  eligible: {
    ruleSummary: string;
    residents: NewYearOfferEligibleResident[];
    offers: NewYearOfferEligibleOffer[];
    excluded: string[];
  };
  urls: {
    statusJson: string;
    checkoutEndpoint: string;
    walletPage: string;
    storefrontPage: string;
    mcpEndpoint: string;
    mcpResource: string;
  };
};

export type WalletBonusEntryView = {
  id: string;
  kind: string;
  deltaCents: number;
  note: string | null;
  at: string;
};

export type WalletBonusSummary = {
  campaignId: string;
  hasGrant: boolean;
  status: "none" | "pending_checkout" | "active" | "exhausted" | "expired" | "revoked" | "oversold";
  availableBonusCents: number;
  heldBonusCents: number;
  grantedBonusCents: number;
  spentBonusCents: number;
  revokedBonusCents: number;
  expiredBonusCents: number;
  activatedAt: string | null;
  expiresAt: string | null;
  maxEligiblePriceCents: number;
  claimEligible: boolean;
  claimIneligibleReason: string | null;
  pendingSlotNumber: number | null;
  entries: WalletBonusEntryView[];
};

export type NewYearCheckoutStartView = {
  reservationId: string;
  campaignId: string;
  slotNumber: number | null;
  walletId: string;
  walletToken: string | null;
  apiTokenPrefix: string | null;
  checkoutSessionId: string;
  checkoutUrl: string;
  returnUrl: string;
  pollUrl?: string;
  pollToken?: string;
  paidCents: number;
  bonusCents: number;
  totalValueCents: number;
  bonusDurationDays: number;
  remainingSlots: number;
  paymentMethodTypes: string[];
};

export type NewYearCheckoutConfirmView = {
  reservationId: string;
  campaignId: string;
  slotNumber: number | null;
  status: "open" | "claimed" | "expired" | "revoked" | "rejected_duplicate" | "oversold";
  statusNote: string | null;
  paidCents: number;
  bonusGrantedCents: number;
  paidBalanceCents: number;
  availableBonusCents: number;
  bonusExpiresAt: string | null;
  alreadyCredited: boolean;
  walletId: string;
};

export type StartNewYearCheckoutOutcome =
  | { ok: true; view: NewYearCheckoutStartView }
  | {
      ok: false;
      code:
        | "closed"
        | "sold-out"
        | "already-claimed"
        | "already-reserved"
        | "frozen"
        | "cap"
        | "unauthorized"
        | "invalid"
        | "unconfigured";
      detail: string;
    };

export type ConfirmNewYearCheckoutOutcome =
  | { ok: true; view: NewYearCheckoutConfirmView }
  | {
      ok: false;
      code: "not-found" | "forbidden" | "frozen" | "invalid-session" | "unverified-customer" | "unconfigured";
      detail: string;
    };

export type ReservePromoSplitOutcome =
  | {
      ok: true;
      grantId: string | null;
      bonusCents: number;
      paidCents: number;
    }
  | {
      ok: false;
      code: "frozen" | "insufficient-balance";
      detail: string;
      balanceCents: number;
      availableBonusCents: number;
    };
