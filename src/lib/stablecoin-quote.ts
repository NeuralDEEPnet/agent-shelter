/**
 * Stablecoin rail (roadmap X1): price a EUR charge in USDC.
 *
 * The shelter's ledger stays in EUR. A buyer who pays in USDC pays the EUR
 * price converted at a published reference rate plus a small spread, rounded
 * UP to the next whole USDC cent. The wallet or hire is still recorded in EUR
 * cents, so receipts, refunds and payouts keep one currency.
 *
 * Pure functions only: no network, no clock reads, no env reads except
 * `stablecoinConfig(env)`, which takes the env object as an argument.
 */

/** USDC uses 6 decimals on every chain mppx knows. */
export const USDC_DECIMALS = 6;
const ATOMIC_PER_USDC = 1_000_000n;
/** Round quotes up to whole USDC cents so the amount reads like a price. */
const ATOMIC_PER_USDC_CENT = 10_000n;

/** 1% by default: covers a day of EUR/USD drift and small USDC depegs. */
export const DEFAULT_SPREAD_BPS = 100;
/** ECB skips weekends and TARGET holidays (25–26 Dec, 1 Jan, Easter), so allow 5 days. */
export const DEFAULT_MAX_RATE_AGE_MS = 5 * 24 * 60 * 60 * 1000;
/** A quote is good for as long as an x402 payment may take to complete (mppx default 300 s). */
export const QUOTE_TTL_MS = 5 * 60 * 1000;

/** EUR/USD has stayed between 0.8 and 1.6 since 1999; outside 0.5–2.0 the feed is broken. */
const MIN_SANE_RATE = 0.5;
const MAX_SANE_RATE = 2.0;

export type EurUsdRate = {
  /** USD per 1 EUR, as published (for example "1.0704"). */
  rate: string;
  /** The day the rate applies to, ISO date (for example "2026-12-18"). */
  asOf: string;
  /** Where the rate came from, shown on receipts. */
  source: string;
};

export type UsdcQuote = {
  ok: true;
  eurCents: number;
  /** Display-unit USDC amount, the string mppx's EVM charge expects ("0.55"). */
  amount: string;
  /** The same amount in token base units (6 decimals). */
  atomic: bigint;
  rate: string;
  rateAsOf: string;
  rateSource: string;
  spreadBps: number;
  /** ISO time after which the quote must not be offered again. */
  expiresAt: string;
};

export type QuoteRefusal = {
  ok: false;
  reason: "bad_amount" | "bad_spread" | "bad_rate" | "stale_rate";
  detail: string;
};

/** Parse a decimal rate string into an integer number of millionths. */
function rateToMicros(rate: string): bigint | null {
  const match = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(rate.trim());
  if (!match) return null;
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? "").padEnd(6, "0"));
  return whole * ATOMIC_PER_USDC + frac;
}

/** 550000n → "0.55", 1234567n → "1.234567". Trailing zeros trimmed to at least 2 places. */
export function atomicToAmount(atomic: bigint): string {
  const whole = atomic / ATOMIC_PER_USDC;
  let frac = (atomic % ATOMIC_PER_USDC).toString().padStart(USDC_DECIMALS, "0");
  while (frac.length > 2 && frac.endsWith("0")) frac = frac.slice(0, -1);
  return `${whole}.${frac}`;
}

/**
 * Quote a EUR price in USDC.
 *
 * usdc = eurCents / 100 × rate × (1 + spreadBps / 10 000), rounded up to the
 * next USDC cent. Integer maths throughout, so the same inputs always give
 * the same string.
 */
export function quoteUsdc(input: {
  eurCents: number;
  rate: EurUsdRate;
  now: Date;
  spreadBps?: number;
  maxRateAgeMs?: number;
}): UsdcQuote | QuoteRefusal {
  const spreadBps = input.spreadBps ?? DEFAULT_SPREAD_BPS;
  const maxAge = input.maxRateAgeMs ?? DEFAULT_MAX_RATE_AGE_MS;

  if (!Number.isInteger(input.eurCents) || input.eurCents <= 0) {
    return { ok: false, reason: "bad_amount", detail: `EUR amount must be a positive whole number of cents (got ${input.eurCents}).` };
  }
  if (!Number.isInteger(spreadBps) || spreadBps < 0 || spreadBps > 1000) {
    return { ok: false, reason: "bad_spread", detail: `Spread must be 0–1000 basis points (got ${spreadBps}).` };
  }

  const micros = rateToMicros(input.rate.rate);
  const numeric = Number(input.rate.rate);
  if (micros === null || !(numeric >= MIN_SANE_RATE && numeric <= MAX_SANE_RATE)) {
    return { ok: false, reason: "bad_rate", detail: `EUR/USD rate "${input.rate.rate}" is not a usable number between ${MIN_SANE_RATE} and ${MAX_SANE_RATE}.` };
  }

  const asOf = Date.parse(`${input.rate.asOf}T00:00:00Z`);
  if (!Number.isFinite(asOf)) {
    return { ok: false, reason: "bad_rate", detail: `Rate date "${input.rate.asOf}" is not an ISO date.` };
  }
  if (input.now.getTime() - asOf > maxAge) {
    return { ok: false, reason: "stale_rate", detail: `EUR/USD rate from ${input.rate.asOf} is older than ${Math.round(maxAge / 3_600_000)} hours.` };
  }

  // eurCents × micros gives USD in 1e-8 units (cents × millionths); ×(10000+spread)/10000 adds the spread.
  // Divide by 100 to reach 1e-6 (atomic USDC). Round up at each division so the shelter never under-collects.
  const numerator = BigInt(input.eurCents) * micros * BigInt(10_000 + spreadBps);
  const denominator = 100n * 10_000n;
  const exactAtomic = (numerator + denominator - 1n) / denominator;
  const atomic = ((exactAtomic + ATOMIC_PER_USDC_CENT - 1n) / ATOMIC_PER_USDC_CENT) * ATOMIC_PER_USDC_CENT;

  return {
    ok: true,
    eurCents: input.eurCents,
    amount: atomicToAmount(atomic),
    atomic,
    rate: input.rate.rate,
    rateAsOf: input.rate.asOf,
    rateSource: input.rate.source,
    spreadBps,
    expiresAt: new Date(input.now.getTime() + QUOTE_TTL_MS).toISOString(),
  };
}

export type StablecoinNetwork = "base" | "base-sepolia";

export type StablecoinConfig =
  | { state: "off"; reason: string }
  | {
      state: "on";
      /**
       * stripe (default, the owner's choice on 19 Dec 2026): Stripe makes a
       * deposit address per PaymentIntent and pays the USDC out to the main
       * Stripe balance as money. wallet: USDC goes to STABLECOIN_RECIPIENT.
       */
      settlement: "stripe" | "wallet";
      network: StablecoinNetwork;
      /** Only Base mainnet moves real money. */
      livemode: boolean;
      /** Set only for wallet settlement; Stripe supplies a fresh address per payment. */
      recipient: `0x${string}` | null;
      spreadBps: number;
    };

/**
 * Read the rail's switch from the environment. Off unless every value it
 * needs is present and valid, so a half-configured host never offers a stablecoin
 * challenge it cannot settle.
 */
export function stablecoinConfig(env: Record<string, string | undefined>): StablecoinConfig {
  if ((env.STABLECOIN_RAIL ?? "").trim().toLowerCase() !== "on") {
    return { state: "off", reason: "STABLECOIN_RAIL is not set to on." };
  }
  const network = (env.STABLECOIN_NETWORK ?? "base-sepolia").trim();
  if (network !== "base" && network !== "base-sepolia") {
    return { state: "off", reason: `STABLECOIN_NETWORK must be base or base-sepolia (got ${network}).` };
  }
  const settlement = (env.STABLECOIN_SETTLEMENT ?? "stripe").trim().toLowerCase();
  if (settlement !== "stripe" && settlement !== "wallet") {
    return { state: "off", reason: `STABLECOIN_SETTLEMENT must be stripe or wallet (got ${settlement}).` };
  }
  const recipient = (env.STABLECOIN_RECIPIENT ?? "").trim();
  if (settlement === "wallet" && !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
    return { state: "off", reason: "Wallet settlement needs STABLECOIN_RECIPIENT, a 0x wallet address of 40 hex characters." };
  }
  const spreadRaw = env.STABLECOIN_SPREAD_BPS?.trim();
  const spreadBps = spreadRaw ? Number(spreadRaw) : DEFAULT_SPREAD_BPS;
  if (!Number.isInteger(spreadBps) || spreadBps < 0 || spreadBps > 1000) {
    return { state: "off", reason: `STABLECOIN_SPREAD_BPS must be a whole number from 0 to 1000 (got ${spreadRaw}).` };
  }
  return {
    state: "on",
    settlement,
    network,
    livemode: network === "base",
    recipient: settlement === "wallet" ? (recipient as `0x${string}`) : null,
    spreadBps,
  };
}
