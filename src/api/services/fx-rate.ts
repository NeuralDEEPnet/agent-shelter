/**
 * EUR/USD reference rate for the stablecoin rail (roadmap X1).
 *
 * Source: the European Central Bank's daily euro foreign exchange reference
 * rates, published around 16:00 CET on TARGET working days. Free, no key, and
 * the rate EU accountants already use. Cached for an hour; on a failed fetch
 * the last good rate is kept, and `quoteUsdc` refuses it once it is too old.
 */
import type { EurUsdRate } from "../../lib/stablecoin-quote";

export const ECB_DAILY_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const ECB_SOURCE = "ECB euro reference rate";
const CACHE_MS = 60 * 60 * 1000;

/** Pull the USD rate and its date out of the ECB daily XML. */
export function parseEcbDaily(xml: string): EurUsdRate | null {
  const day = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>/.exec(xml);
  const usd = /<Cube\s+currency=['"]USD['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/.exec(xml);
  if (!day || !usd) return null;
  return { rate: usd[1], asOf: day[1], source: ECB_SOURCE };
}

type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

let cached: { rate: EurUsdRate; fetchedAt: number } | null = null;

export function clearFxRateCache(): void {
  cached = null;
}

/**
 * The current EUR/USD rate, or null if none was ever fetched. Never throws:
 * a stablecoin quote is optional, and card payments must keep working.
 */
export async function eurUsdRate(options: { fetcher?: Fetcher; now?: number } = {}): Promise<EurUsdRate | null> {
  const now = options.now ?? Date.now();
  if (cached && now - cached.fetchedAt < CACHE_MS) return cached.rate;

  const fetcher: Fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  try {
    const response = await fetcher(ECB_DAILY_URL, { signal: AbortSignal.timeout(5_000) });
    if (response.ok) {
      const parsed = parseEcbDaily(await response.text());
      if (parsed) {
        cached = { rate: parsed, fetchedAt: now };
        return parsed;
      }
    }
  } catch {
    // Fall through to the last good rate.
  }
  return cached?.rate ?? null;
}
