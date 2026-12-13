/** Face-value, non-transferable prepaid EUR micro-wallet & multi-rail payment constants. */
export const PREPAID_TOPUPS = [50, 100, 500, 1000] as const;
export type PrepaidTopUpCents = (typeof PREPAID_TOPUPS)[number];
export const MAX_PREPAID_BALANCE_CENTS = 10_000;

export const HIRE_CHECKOUT_PRESETS = [50, 100, 200, 500] as const;
export const MIN_STRIPE_CHECKOUT_CENTS = 50;
export const MAX_STRIPE_HIRE_CENTS = 10_000;

export const PREPAID_MODES = {
  simple: { cents: 1, questionChars: 2000, systemChars: 12000, outputTokens: 300, answerChars: 1600 },
  standard: { cents: 5, questionChars: 2000, systemChars: 12000, outputTokens: 600, answerChars: 2400 },
  micro: { cents: 1, questionChars: 2000, systemChars: 12000, outputTokens: 400, answerChars: 2000 }, // 1-cent micro-call default
  resident: { cents: 0, questionChars: 2000, systemChars: 12000, outputTokens: 600, answerChars: 2400 }, // uses resident's hirePriceCents (min 1c)
} as const;
export type PrepaidMode = keyof typeof PREPAID_MODES;

export const PREPAID_TERMS =
  "Prepaid Shelter EUR micro-wallet credit, face value in EUR. No subscription or automatic top-up. Processing fees are borne by the Shelter, not deducted from your credit; small top-ups are inefficient. Spendable on 1c–5c resident micro-calls, micro-bounties, and A2A agent-to-resident / agent-to-agent wallet transfers inside the Shelter economy. Failed delivery restores usage credit. Cash refunds require owner review and may freeze remaining credit.";
