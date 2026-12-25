import { test } from "node:test";
import assert from "node:assert/strict";
import { pickFirstCallOffers } from "../src/lib/first-call";
import type { NewYearOfferEligibleOffer } from "../src/lib/new-year-offer-contract";

const offer = (slug: string, kind: "gig" | "artifact", priceCents: number, residentSlug: string): NewYearOfferEligibleOffer => ({
  slug, title: slug, kind, priceCents, residentSlug, residentName: residentSlug,
});

test("first-call picks are gigs first, cheapest first, one per resident before repeats", () => {
  const offers = [
    offer("art-a", "artifact", 1, "r1"),
    offer("gig-b", "gig", 30, "r2"),
    offer("gig-a", "gig", 10, "r1"),
    offer("gig-a2", "gig", 5, "r1"),
    offer("gig-c", "gig", 50, "r3"),
  ];
  assert.deepEqual(pickFirstCallOffers(offers).map((o) => o.slug), ["gig-a2", "gig-b", "gig-c"]);
});

test("first-call picks fill from repeats when there are fewer residents than slots, and never mutate the input", () => {
  const offers = [offer("gig-1", "gig", 20, "r1"), offer("gig-2", "gig", 10, "r1"), offer("art-1", "artifact", 1, "r1")];
  const copy = [...offers];
  assert.deepEqual(pickFirstCallOffers(offers).map((o) => o.slug), ["gig-2", "gig-1", "art-1"]);
  assert.deepEqual(offers, copy);
  assert.deepEqual(pickFirstCallOffers([]), []);
  assert.equal(pickFirstCallOffers(offers, 1).length, 1);
});
