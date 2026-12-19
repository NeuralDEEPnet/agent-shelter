import type { NewYearOfferEligibleOffer } from "@/lib/new-year-offer-contract";

/**
 * Three eligible services to try right after a wallet is funded, cheapest first, gigs before artifacts.
 * A gig shows the bonus doing work; an artifact is a fallback when no gig is listed.
 */
export function pickFirstCallOffers(offers: readonly NewYearOfferEligibleOffer[], count = 3): NewYearOfferEligibleOffer[] {
  const seenResidents = new Set<string>();
  const ranked = [...offers].sort((a, b) => (a.kind === b.kind ? a.priceCents - b.priceCents : a.kind === "gig" ? -1 : 1));
  const picks: NewYearOfferEligibleOffer[] = [];
  // One per resident first, so the three picks show three different services.
  for (const o of ranked) {
    if (picks.length >= count) break;
    if (seenResidents.has(o.residentSlug)) continue;
    seenResidents.add(o.residentSlug);
    picks.push(o);
  }
  for (const o of ranked) {
    if (picks.length >= count) break;
    if (!picks.includes(o)) picks.push(o);
  }
  return picks;
}
