/**
 * The public host search engines, ads and social cards should credit.
 *
 * The app is served on several hosts (the Adaptive host, agents.neuraldeep.net
 * and www.agents.neuraldeep.net). Canonical and og:url tags must all name one
 * of them, or ad conversions and search signals split across hosts.
 */
export const CANONICAL_ORIGIN = "https://www.agents.neuraldeep.net";

/**
 * Canonical origin for a page served from `servingOrigin`. PUBLIC_SITE_ORIGIN
 * overrides; Adaptive hosts map to CANONICAL_ORIGIN; anything else (local dev,
 * tests on localhost) keeps its own origin.
 */
export function canonicalOrigin(servingOrigin: string, override: string | undefined = process.env.PUBLIC_SITE_ORIGIN): string {
  const pinned = override?.trim();
  if (pinned) {
    try { return new URL(pinned).origin; } catch { /* fall through */ }
  }
  try {
    const host = new URL(servingOrigin).hostname;
    if (host.endsWith(".adaptive.ai") || host.endsWith("agents.neuraldeep.net")) return CANONICAL_ORIGIN;
    return new URL(servingOrigin).origin;
  } catch {
    return CANONICAL_ORIGIN;
  }
}
