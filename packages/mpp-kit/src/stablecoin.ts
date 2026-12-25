/**
 * Stablecoin rail (USDC on Base / Base Sepolia) for @neuraldeep/mpp-kit.
 *
 * Self-contained copy of the EUR → USDC quoting maths, ECB daily reference rate
 * reader, and switch validation (matching `src/lib/stablecoin-quote.ts` and
 * `src/api/services/fx-rate.ts`), plus Stripe's x402 deposit-address and
 * transaction-verification PaymentIntent helpers (`2026-07-29.preview`, matching
 * https://docs.stripe.com/payments/machine/x402 and mppx 0.10.1).
 *
 * The switch is OFF by default (`STABLECOIN_RAIL` unset) and defaults to Base
 * Sepolia testnet (`STABLECOIN_NETWORK=base-sepolia`). Only `STABLECOIN_NETWORK=base`
 * targets mainnet USDC.
 */

/** USDC uses 6 decimals on Base and Base Sepolia. */
export const USDC_DECIMALS = 6;
const ATOMIC_PER_USDC = 1_000_000n;
const ATOMIC_PER_USDC_CENT = 10_000n;

/** 1% default spread over the ECB reference rate. */
export const DEFAULT_SPREAD_BPS = 100;
/** ECB skips weekends and TARGET holidays, so allow up to 5 days. */
export const DEFAULT_MAX_RATE_AGE_MS = 5 * 24 * 60 * 60 * 1000;
/** Match mppx's default 300 s x402 completion window. */
export const QUOTE_TTL_MS = 5 * 60 * 1000;

const MIN_SANE_RATE = 0.5;
const MAX_SANE_RATE = 2.0;

export const ECB_DAILY_URL =
  "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const ECB_SOURCE = "ECB euro reference rate";
const FX_CACHE_MS = 60 * 60 * 1000;

/** Stripe preview API version required for `/v1/crypto/deposit_addresses` and `crypto` PaymentIntents. */
export const STRIPE_CRYPTO_PREVIEW_VERSION = "2026-07-29.preview";
/** Public x402 testnet facilitator documented by Stripe for Base Sepolia. */
export const DEFAULT_TESTNET_FACILITATOR_URL = "https://x402.org/facilitator";

export type EurUsdRate = {
  /** USD per 1 EUR, as published (e.g. `"1.0704"`). */
  rate: string;
  /** ISO date the rate applies to (e.g. `"2026-12-18"`). */
  asOf: string;
  /** Provenance label. */
  source: string;
};

export type UsdcQuote = {
  ok: true;
  eurCents: number;
  /** Display-unit USDC string expected by `mppx/evm/server` (e.g. `"0.55"`). */
  amount: string;
  /** Atomic USDC base units (6 decimals). */
  atomic: bigint;
  rate: string;
  rateAsOf: string;
  rateSource: string;
  spreadBps: number;
  /** ISO timestamp after which the quote expires. */
  expiresAt: string;
};

export type QuoteRefusal = {
  ok: false;
  reason: "bad_amount" | "bad_spread" | "bad_rate" | "stale_rate";
  detail: string;
};

export type StablecoinNetwork = "base" | "base-sepolia";

export type StablecoinConfig =
  | { state: "off"; reason: string }
  | {
      state: "on";
      settlement: "stripe" | "wallet";
      network: StablecoinNetwork;
      /** Only Base mainnet moves real money. */
      livemode: boolean;
      /** Set only for wallet settlement; Stripe supplies a Base deposit address. */
      recipient: `0x${string}` | null;
      spreadBps: number;
    };

export type StablecoinFacilitator =
  | string
  | {
      verify: (
        paymentPayload: unknown,
        paymentRequirements: unknown,
      ) => Promise<{
        isValid: boolean;
        invalidReason?: string;
        invalidMessage?: string;
        payer?: string;
      }>;
      settle: (
        paymentPayload: unknown,
        paymentRequirements: unknown,
      ) => Promise<{
        success: boolean;
        transaction: string;
        network: string;
        errorReason?: string;
        errorMessage?: string;
        payer?: string;
      }>;
    };

export function isEvmAddress(value: unknown): value is `0x${string}` {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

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
 * Quote a EUR price in USDC with integer BigInt ceiling maths, rounded up to
 * whole USDC cents so the shelter never collects less than the EUR price.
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
    return {
      ok: false,
      reason: "bad_amount",
      detail: `EUR amount must be a positive whole number of cents (got ${input.eurCents}).`,
    };
  }
  if (!Number.isInteger(spreadBps) || spreadBps < 0 || spreadBps > 1000) {
    return {
      ok: false,
      reason: "bad_spread",
      detail: `Spread must be 0–1000 basis points (got ${spreadBps}).`,
    };
  }

  const micros = rateToMicros(input.rate.rate);
  const numeric = Number(input.rate.rate);
  if (micros === null || !(numeric >= MIN_SANE_RATE && numeric <= MAX_SANE_RATE)) {
    return {
      ok: false,
      reason: "bad_rate",
      detail: `EUR/USD rate "${input.rate.rate}" is not a usable number between ${MIN_SANE_RATE} and ${MAX_SANE_RATE}.`,
    };
  }

  const asOf = Date.parse(`${input.rate.asOf}T00:00:00Z`);
  if (!Number.isFinite(asOf)) {
    return {
      ok: false,
      reason: "bad_rate",
      detail: `Rate date "${input.rate.asOf}" is not an ISO date.`,
    };
  }
  if (input.now.getTime() - asOf > maxAge) {
    return {
      ok: false,
      reason: "stale_rate",
      detail: `EUR/USD rate from ${input.rate.asOf} is older than ${Math.round(maxAge / 3_600_000)} hours.`,
    };
  }

  const numerator = BigInt(input.eurCents) * micros * BigInt(10_000 + spreadBps);
  const denominator = 100n * 10_000n;
  const exactAtomic = (numerator + denominator - 1n) / denominator;
  const atomic =
    ((exactAtomic + ATOMIC_PER_USDC_CENT - 1n) / ATOMIC_PER_USDC_CENT) *
    ATOMIC_PER_USDC_CENT;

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

/**
 * Read the stablecoin rail switch from env. Off unless every required field is
 * present and valid, so a half-configured host never advertises a rail it
 * cannot settle.
 */
export function stablecoinConfig(
  env: Record<string, string | undefined>,
): StablecoinConfig {
  if ((env.STABLECOIN_RAIL ?? "").trim().toLowerCase() !== "on") {
    return { state: "off", reason: "STABLECOIN_RAIL is not set to on." };
  }
  const network = (env.STABLECOIN_NETWORK ?? "base-sepolia").trim();
  if (network !== "base" && network !== "base-sepolia") {
    return {
      state: "off",
      reason: `STABLECOIN_NETWORK must be base or base-sepolia (got ${network}).`,
    };
  }
  const settlement = (env.STABLECOIN_SETTLEMENT ?? "stripe").trim().toLowerCase();
  if (settlement !== "stripe" && settlement !== "wallet") {
    return {
      state: "off",
      reason: `STABLECOIN_SETTLEMENT must be stripe or wallet (got ${settlement}).`,
    };
  }
  const recipient = (env.STABLECOIN_RECIPIENT ?? "").trim();
  if (settlement === "wallet" && !isEvmAddress(recipient)) {
    return {
      state: "off",
      reason:
        "Wallet settlement needs STABLECOIN_RECIPIENT, a 0x wallet address of 40 hex characters.",
    };
  }
  const spreadRaw = env.STABLECOIN_SPREAD_BPS?.trim();
  const spreadBps = spreadRaw ? Number(spreadRaw) : DEFAULT_SPREAD_BPS;
  if (!Number.isInteger(spreadBps) || spreadBps < 0 || spreadBps > 1000) {
    return {
      state: "off",
      reason: `STABLECOIN_SPREAD_BPS must be a whole number from 0 to 1000 (got ${spreadRaw}).`,
    };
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

/** Pull the USD rate and its date out of the ECB daily XML. */
export function parseEcbDaily(xml: string): EurUsdRate | null {
  const day = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>/.exec(xml);
  const usd = /<Cube\s+currency=['"]USD['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/.exec(xml);
  if (!day || !usd) return null;
  return { rate: usd[1], asOf: day[1], source: ECB_SOURCE };
}

type Fetcher = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

let cachedFx: { rate: EurUsdRate; fetchedAt: number } | null = null;

export function clearFxRateCache(): void {
  cachedFx = null;
}

/**
 * Fetch and cache the ECB EUR/USD daily reference rate for one hour. Never
 * throws: on network failure the last good rate is returned (or null).
 */
export async function eurUsdRate(
  options: { fetcher?: Fetcher; now?: number } = {},
): Promise<EurUsdRate | null> {
  const now = options.now ?? Date.now();
  if (cachedFx && now - cachedFx.fetchedAt < FX_CACHE_MS) return cachedFx.rate;

  const fetcher: Fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  try {
    const response = await fetcher(ECB_DAILY_URL, {
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) {
      const parsed = parseEcbDaily(await response.text());
      if (parsed) {
        cachedFx = { rate: parsed, fetchedAt: now };
        return parsed;
      }
    }
  } catch {
    // Fall through to the last good rate.
  }
  return cachedFx?.rate ?? null;
}

/** Flat string map stored in both the EVM challenge `meta` and the settled `PaymentRecord.meta`. */
export function quoteMetaOf(
  quote: UsdcQuote,
  network: StablecoinNetwork,
): Record<string, string> {
  return {
    payCurrency: "usdc",
    payAmount: quote.amount,
    fxRate: quote.rate,
    fxRateAsOf: quote.rateAsOf,
    spreadBps: String(quote.spreadBps),
    network,
  };
}

export type StripeCryptoClient = {
  paymentIntents: {
    create: (
      params: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) => Promise<{
      id: string;
      status: string;
      lastResponse?: { headers?: Record<string, string> } | undefined;
    }>;
  };
  rawRequest?: (
    method: "GET" | "POST",
    path: string,
    params?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
};

/**
 * Resolve or create the merchant's Stripe crypto deposit address on Base via
 * Stripe's `/v1/crypto/deposit_addresses` preview API
 * (https://docs.stripe.com/payments/machine/x402).
 *
 * Returns `null` (never throws) if the client does not expose `rawRequest` or
 * the Stripe account does not have crypto deposit addresses enabled — callers
 * fall back to card-only.
 */
export async function resolveStripeDepositAddress(
  client: StripeCryptoClient,
  network: "base" = "base",
): Promise<`0x${string}` | null> {
  if (!client.rawRequest) return null;
  const reqOpts = { apiVersion: STRIPE_CRYPTO_PREVIEW_VERSION };
  try {
    const listed = (await client.rawRequest(
      "GET",
      `/v1/crypto/deposit_addresses?network=${network}&limit=1`,
      undefined,
      reqOpts,
    )) as { data?: Array<{ address?: unknown }> } | undefined;
    const existing = listed?.data?.[0]?.address;
    if (isEvmAddress(existing)) return existing;

    const created = (await client.rawRequest(
      "POST",
      "/v1/crypto/deposit_addresses",
      { network },
      reqOpts,
    )) as { address?: unknown } | undefined;
    return isEvmAddress(created?.address) ? created.address : null;
  } catch {
    return null;
  }
}

/**
 * Record an already-settled on-chain USDC transfer as a Stripe PaymentIntent in
 * `transaction_verification` mode on Base so funds settle to the Stripe balance
 * and appear in the Dashboard. Never throws into the paid response path.
 */
export async function recordStripeCryptoPayment(
  client: StripeCryptoClient,
  params: {
    usdcCents: number;
    transactionHash: string;
    metadata: Record<string, string>;
  },
): Promise<{ ok: true; paymentIntentId: string } | { ok: false; error: string }> {
  if (!Number.isInteger(params.usdcCents) || params.usdcCents < 1) {
    return {
      ok: false,
      error: `USDC cents (${params.usdcCents}) is below Stripe's 1-cent recording minimum.`,
    };
  }
  try {
    const pi = await client.paymentIntents.create(
      {
        amount: params.usdcCents,
        currency: "usd",
        confirm: true,
        payment_method_data: { type: "crypto" },
        payment_method_types: ["crypto"],
        payment_method_options: {
          crypto: {
            mode: "transaction_verification",
            transaction_verification_options: {
              network: "base",
              transaction_hash: params.transactionHash,
            },
          },
        },
        metadata: params.metadata,
      },
      {
        apiVersion: STRIPE_CRYPTO_PREVIEW_VERSION,
        idempotencyKey: params.transactionHash,
      },
    );
    return { ok: true, paymentIntentId: pi.id };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
