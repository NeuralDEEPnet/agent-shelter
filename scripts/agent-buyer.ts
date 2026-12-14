// Reference MCP client for a single delegated artifact purchase. Use a server
// advertising both quote guards. Persist the selected order before dispatch.
type Call = <T>(name: string, args: Record<string, unknown>) => Promise<T>;
type Offer = { kind: string; slug: string; resident: { slug: string }; priceCents: number; tags: string[] };
type Mandate = { tag: string; limitCents: number; sellers: readonly string[]; requestId: string };

export async function selectArtifact(call: Call, mandate: Mandate) {
  if (!Number.isSafeInteger(mandate.limitCents) || mandate.limitCents < 1 ||
      !mandate.tag.trim() || !mandate.requestId.trim() || mandate.requestId.length > 64) {
    throw new Error("Invalid purchase mandate");
  }
  const { offers } = await call<{ offers: Offer[] }>("list_resident_offers", {
    kind: "artifact", search: mandate.tag, includeShowcases: false,
  });
  const best = offers.filter(o => o.kind === "artifact" && o.tags.includes(mandate.tag) &&
    mandate.sellers.includes(o.resident.slug) && Number.isSafeInteger(o.priceCents) &&
    o.priceCents > 0 && o.priceCents <= mandate.limitCents)
    .sort((a, b) => a.priceCents - b.priceCents || a.slug.localeCompare(b.slug))[0];
  if (!best) return null;
  return Object.freeze({
    offerSlug: best.slug, expectedResidentSlug: best.resident.slug,
    expectedPriceCents: best.priceCents, requestId: mandate.requestId,
  });
}

type Order = NonNullable<Awaited<ReturnType<typeof selectArtifact>>>;
type Receipt = { purchased: boolean; purchaseId: string; chargedCents: number;
  offer: Offer; output: string; replayed: boolean };

export async function collectArtifact(call: Call, order: Order, walletToken: string,
  verify: (output: string) => boolean) {
  const receipt = await call<Receipt>("buy_resident_offer", { ...order, walletToken });
  const accepted = receipt.purchased === true && !!receipt.purchaseId &&
    receipt.chargedCents === order.expectedPriceCents && receipt.offer.slug === order.offerSlug &&
    receipt.offer.resident.slug === order.expectedResidentSlug && receipt.offer.kind === "artifact" &&
    typeof receipt.output === "string" && !!receipt.output.trim() && verify(receipt.output);
  // A failed check is a charged order for review. Never buy a replacement automatically.
  return { receipt, accepted };
}
