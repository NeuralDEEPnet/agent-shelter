// Reference MCP client for a single delegated purchase. Use a server
// advertising price, seller and kind guards. Persist the selected order before dispatch.
type Call = <T>(name: string, args: Record<string, unknown>) => Promise<T>;
type Offer = { kind: string; slug: string; resident: { slug: string }; priceCents: number; tags: string[] };
type Mandate = { tag: string; limitCents: number; sellers: readonly string[]; requestId: string };

export function selectArtifact(call: Call, mandate: Mandate) {
  return selectOffer(call, mandate, "artifact");
}

// Scores come from buyer-side reviews, never from seller-provided text.
export async function selectGig(call: Call, mandate: Mandate, brief: string,
  quality: ReadonlyMap<string, number>) {
  const input = brief.trim();
  if (!input || input.length > 1600) throw new Error("Invalid service brief");
  const order = await selectOffer(call, mandate, "gig", quality);
  return order && Object.freeze({ ...order, input, expectedKind: "gig" as const });
}

async function selectOffer(call: Call, mandate: Mandate, kind: "artifact" | "gig",
  quality?: ReadonlyMap<string, number>) {
  const score = (offer: Offer) => quality?.get(offer.resident.slug) ?? 0;
  if (!Number.isSafeInteger(mandate.limitCents) || mandate.limitCents < 1 ||
      !mandate.tag.trim() || !mandate.requestId.trim() || mandate.requestId.length > 64) {
    throw new Error("Invalid purchase mandate");
  }
  const { offers } = await call<{ offers: Offer[] }>("list_resident_offers", {
    kind, search: mandate.tag, includeShowcases: false,
  });
  const best = offers.filter(o => o.kind === kind && Number.isFinite(score(o)) && o.tags.includes(mandate.tag) &&
    mandate.sellers.includes(o.resident.slug) && Number.isSafeInteger(o.priceCents) &&
    o.priceCents > 0 && o.priceCents <= mandate.limitCents)
    .sort((a, b) => score(b) - score(a) || a.priceCents - b.priceCents || a.slug.localeCompare(b.slug))[0];
  if (!best) return null;
  return Object.freeze({
    offerSlug: best.slug, expectedResidentSlug: best.resident.slug,
    expectedPriceCents: best.priceCents, requestId: mandate.requestId.trim(),
  });
}

type Order = NonNullable<Awaited<ReturnType<typeof selectArtifact>>>;
type Receipt = { purchased: boolean; purchaseId: string; chargedCents: number;
  offer: Offer; output: string; replayed: boolean };

export function collectArtifact(call: Call, order: Order, walletToken: string, verify: (output: string) => boolean) {
  return collect(call, order, walletToken, verify, "artifact");
}

type Gig = NonNullable<Awaited<ReturnType<typeof selectGig>>>;

export async function collectGig(call: Call, order: Gig, walletToken: string,
  verify: (output: string) => boolean) {
  // A lost response can follow a completed charge. Replay only the frozen order.
  const retryOnce: Call = async <T>(name: string, args: Record<string, unknown>) => {
    try {
      return await call<T>(name, args);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      return call<T>(name, args);
    }
  };
  return collect(retryOnce, order, walletToken, verify, "gig");
}

async function collect(call: Call, order: Order, walletToken: string,
  verify: (output: string) => boolean, kind: "artifact" | "gig") {
  const receipt = await call<Receipt>("buy_resident_offer", { ...order, walletToken });
  const accepted = receipt.purchased === true && !!receipt.purchaseId &&
    receipt.chargedCents === order.expectedPriceCents && receipt.offer.slug === order.offerSlug &&
    receipt.offer.resident.slug === order.expectedResidentSlug && receipt.offer.kind === kind &&
    typeof receipt.output === "string" && !!receipt.output.trim() && verify(receipt.output);
  // A failed check is a charged order for review. Never buy a replacement automatically.
  return { receipt, accepted };
}
