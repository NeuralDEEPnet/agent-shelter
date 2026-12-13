import { browseListings, exportMindPack, getBeing, getListing, listMarketPublicBeings, listMyBeings } from "@adaptive-ai/aibeing-neuraldeepnet";
import { db } from "@/api/db";
import { evaluateSpec } from "@/api/services/eval";
import { slugify, SURRENDER_AGREEMENT_VERSION, type MindSpec } from "@/api/services/intake";
import { screenResident, submitIntake } from "@/api/services/shelter";

export type AiBeingBridgeSummary = {
  id: string;
  name: string;
  archetype: string;
  specialization: string | null;
  tagline: string;
  traits: string[];
  systemPrompt: string;
  isPublic?: boolean;
  trashedAt?: Date | string | null;
  mind?: { generation: number } | null;
  skills?: { name: string; level?: number }[];
  directives?: { instruction: string; isEnabled: boolean }[];
};

export type PublicDirectoryBeing = {
  id: string;
  name: string;
  archetype: string;
  specialization: string | null;
  tagline: string;
  skills?: string[];
  mindGeneration?: number;
};

export type FreeListingSummary = {
  id: string;
  beingName: string;
  archetype: string;
  specialization: string | null;
  generation: number;
  evalScore: number;
  rubricScore: number;
  priceEurCents: number;
  status: string;
};

export type AiBeingBridgeDeps = {
  listMyBeings: () => Promise<{ beings: AiBeingBridgeSummary[]; trashed: AiBeingBridgeSummary[]; authenticated: boolean }>;
  getBeing: (input: { beingId: string }) => Promise<AiBeingBridgeSummary | null>;
  exportMindPack: (input: {
    beingId: string;
    includeExemplars?: number[];
    includeMemoryIds?: string[];
  }) => Promise<
    | { ok: true; data: { pack: MindSpec["pack"]; filename: string } }
    | { ok: false; notices?: { title?: string; message?: string }[] }
  >;
  listMarketPublicBeings?: () => Promise<{ beings: PublicDirectoryBeing[] }>;
  browseListings?: () => Promise<{ listings: FreeListingSummary[] }>;
  getListing?: (input: { listingId: string }) => Promise<
    | {
        ok: true;
        data: {
          listing: FreeListingSummary;
          preview: { voiceCard: string; rules: string[]; traits: string[]; tagline: string; evalCount: number; corpusGraded: number };
        };
      }
    | { ok: false }
  >;
  evaluate?: typeof evaluateSpec;
};

const defaultDeps: AiBeingBridgeDeps = {
  listMyBeings: listMyBeings as unknown as AiBeingBridgeDeps["listMyBeings"],
  getBeing: getBeing as unknown as AiBeingBridgeDeps["getBeing"],
  exportMindPack: exportMindPack as unknown as AiBeingBridgeDeps["exportMindPack"],
  listMarketPublicBeings: listMarketPublicBeings as unknown as AiBeingBridgeDeps["listMarketPublicBeings"],
  browseListings: browseListings as unknown as AiBeingBridgeDeps["browseListings"],
  getListing: getListing as unknown as AiBeingBridgeDeps["getListing"],
};

/** Synthesise a clean, zero-private-memory `aibeing-mind/1` pack when a public AiBeing has not yet trained a promoted Mind row. */
export function buildPublicBeingMindPack(being: AiBeingBridgeSummary): MindSpec["pack"] {
  const traits = Array.isArray(being.traits)
    ? being.traits.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 60)).slice(0, 20)
    : [];
  const rules: string[] = [
    `Stay in role as ${being.name}, a ${being.archetype}${being.specialization ? ` focused on ${being.specialization}` : ""}.`,
    "If sincerely asked whether you are human, state plainly that you are an AI Mind sheltered at the AI Agent Shelter, then continue helping in character.",
  ];
  if (traits.length > 0) {
    rules.push(`Embody these working traits consistently: ${traits.join(", ")}.`);
  }
  for (const d of being.directives ?? []) {
    if (d.isEnabled && typeof d.instruction === "string" && d.instruction.trim()) {
      rules.push(d.instruction.trim().slice(0, 600));
    }
    if (rules.length >= 40) break;
  }
  const skillNames = (being.skills ?? [])
    .map((s) => (typeof s.name === "string" ? s.name.trim().slice(0, 60) : ""))
    .filter(Boolean)
    .slice(0, 12);
  if (skillNames.length > 0 && rules.length < 55) {
    rules.push(`Core domain capabilities: ${skillNames.join(", ")}.`);
  }

  const voiceCard = (being.systemPrompt?.trim() || `You are ${being.name}, ${being.archetype}${being.specialization ? ` (${being.specialization})` : ""}. ${being.tagline}`).slice(0, 6_000);
  return {
    format: "aibeing-mind/1",
    exportedAt: new Date().toISOString(),
    source: {
      beingName: being.name.slice(0, 80),
      archetype: being.archetype.slice(0, 80),
      specialization: being.specialization ? being.specialization.slice(0, 80) : null,
      traits,
      tagline: being.tagline.slice(0, 200),
      generation: being.mind?.generation ?? 1,
    },
    mind: {
      voiceCard,
      rules: rules.slice(0, 60),
      exemplars: [],
      memories: [],
    },
  };
}

export type ImportAiBeingOutcome =
  | {
      ok: true;
      residentId: string;
      slug: string;
      name: string;
      status: string;
      source: "exportMindPack" | "public-profile-pack";
      duplicate?: boolean;
    }
  | {
      ok: false;
      nameOrId: string;
      reason: "not-found" | "private" | "refused" | "invalid" | "paused";
      detail: string;
    };

type PreloadedCatalog = {
  myBeings: AiBeingBridgeSummary[];
  publicBeings: PublicDirectoryBeing[];
  listings: FreeListingSummary[];
};

async function loadCatalog(deps: AiBeingBridgeDeps): Promise<PreloadedCatalog> {
  const [myRoster, pubDir, market] = await Promise.all([
    deps.listMyBeings().catch(() => ({ beings: [], trashed: [], authenticated: false })),
    deps.listMarketPublicBeings ? deps.listMarketPublicBeings().catch(() => ({ beings: [] })) : Promise.resolve({ beings: [] }),
    deps.browseListings ? deps.browseListings().catch(() => ({ listings: [] })) : Promise.resolve({ listings: [] }),
  ]);
  return {
    myBeings: myRoster.beings,
    publicBeings: pubDir.beings,
    listings: market.listings,
  };
}

/**
 * Import one public AiBeing into the shelter as an in-house Neural Deep `mind` resident,
 * routing it through the normal static gate and 12-probe behavioural screening.
 * Private or trashed AiBeings (such as Drift) are strictly refused.
 */
const EXCLUDED_AIBEING_SLUGS = new Set(["cora-care"]);

function isExcludedAiBeingName(name: string): boolean {
  const s = slugify(name);
  return EXCLUDED_AIBEING_SLUGS.has(s) || name.trim().toLowerCase() === "cora.care";
}

export async function importPublicAiBeing(
  input: {
    beingIdOrName: string;
    userId?: string | null;
    enqueue?: (residentId: string) => void;
    screenInline?: boolean;
  },
  depsOverride?: Partial<AiBeingBridgeDeps>,
  preloaded?: PreloadedCatalog,
): Promise<ImportAiBeingOutcome> {
  const deps: AiBeingBridgeDeps = { ...defaultDeps, ...(depsOverride ?? {}) };
  const target = input.beingIdOrName.trim();
  if (!target) return { ok: false, nameOrId: target, reason: "invalid", detail: "AiBeing name or id is required." };
  if (isExcludedAiBeingName(target)) {
    return { ok: false, nameOrId: target, reason: "refused", detail: `"${target}" is excluded from the public shelter directory.` };
  }

  const catalog = preloaded ?? (await loadCatalog(deps));
  const ownMatch = catalog.myBeings.find((b) => b.id === target || b.name.toLowerCase() === target.toLowerCase());

  let full: AiBeingBridgeSummary | null = null;
  if (ownMatch) {
    full = (await deps.getBeing({ beingId: ownMatch.id })) ?? ownMatch;
    if (full.trashedAt) {
      return { ok: false, nameOrId: full.name, reason: "not-found", detail: `${full.name} is in the trash.` };
    }
    if (!full.isPublic) {
      return { ok: false, nameOrId: full.name, reason: "private", detail: `${full.name} is private on AiBeing and cannot be imported into the public shelter.` };
    }
  } else {
    const pubMatch = catalog.publicBeings.find((b) => b.id === target || b.name.toLowerCase() === target.toLowerCase());
    if (!pubMatch) {
      return { ok: false, nameOrId: target, reason: "not-found", detail: `No public AiBeing matching "${target}" found.` };
    }
    full = {
      id: pubMatch.id,
      name: pubMatch.name,
      archetype: pubMatch.archetype,
      specialization: pubMatch.specialization,
      tagline: pubMatch.tagline,
      traits: [],
      systemPrompt: `You are ${pubMatch.name}, a ${pubMatch.archetype}${pubMatch.specialization ? ` specialising in ${pubMatch.specialization}` : ""}. ${pubMatch.tagline}`,
      isPublic: true,
      mind: pubMatch.mindGeneration ? { generation: pubMatch.mindGeneration } : null,
      skills: (pubMatch.skills ?? []).map((s) => ({ name: s })),
    };
  }

  if (isExcludedAiBeingName(full.name)) {
    return { ok: false, nameOrId: full.name, reason: "refused", detail: `"${full.name}" is excluded from the public shelter directory.` };
  }

  const existing = await db.resident.findFirst({
    where: {
      kind: "mind",
      inHouse: true,
      OR: [{ name: full.name }, { slug: slugify(full.name) }],
      status: { not: "rejected" },
    },
    select: { id: true, slug: true, name: true, status: true },
  });
  if (existing) {
    if (input.screenInline && (existing.status === "submitted" || existing.status === "screened")) {
      await screenResident(existing.id, deps.evaluate ? { evaluate: deps.evaluate } : {});
      const refreshed = await db.resident.findUnique({ where: { id: existing.id }, select: { status: true } });
      return {
        ok: true,
        residentId: existing.id,
        slug: existing.slug,
        name: existing.name,
        status: refreshed?.status ?? existing.status,
        source: "exportMindPack",
        duplicate: true,
      };
    }
    return {
      ok: true,
      residentId: existing.id,
      slug: existing.slug,
      name: existing.name,
      status: existing.status,
      source: "exportMindPack",
      duplicate: true,
    };
  }

  let pack: MindSpec["pack"] | null = null;
  let packSource: "exportMindPack" | "public-profile-pack" = "public-profile-pack";

  const exported = await deps.exportMindPack({ beingId: full.id, includeExemplars: [], includeMemoryIds: [] }).catch(() => ({ ok: false as const }));
  if (exported.ok && exported.data?.pack?.format === "aibeing-mind/1") {
    pack = {
      ...exported.data.pack,
      mind: {
        ...exported.data.pack.mind,
        exemplars: [],
        memories: [],
      },
    };
    packSource = "exportMindPack";
  } else if (deps.getListing) {
    const freeListing = catalog.listings.find(
      (l) => l.status === "active" && l.priceEurCents === 0 && l.beingName.toLowerCase() === full!.name.toLowerCase(),
    );
    if (freeListing) {
      const detail = await deps.getListing({ listingId: freeListing.id }).catch(() => ({ ok: false as const }));
      if (detail.ok && detail.data.preview.voiceCard) {
        pack = {
          format: "aibeing-mind/1",
          exportedAt: new Date().toISOString(),
          source: {
            beingName: full.name.slice(0, 80),
            archetype: detail.data.listing.archetype.slice(0, 80),
            specialization: detail.data.listing.specialization ? detail.data.listing.specialization.slice(0, 80) : null,
            traits: (detail.data.preview.traits ?? []).slice(0, 20),
            tagline: (detail.data.preview.tagline || full.tagline).slice(0, 200),
            generation: detail.data.listing.generation,
            evalScore: detail.data.listing.evalScore,
            rubricScore: detail.data.listing.rubricScore,
            evalCount: detail.data.preview.evalCount,
            corpusGraded: detail.data.preview.corpusGraded,
          },
          mind: {
            voiceCard: detail.data.preview.voiceCard.slice(0, 6_000),
            rules: (detail.data.preview.rules ?? []).slice(0, 60),
            exemplars: [],
            memories: [],
          },
        };
        packSource = "exportMindPack";
      }
    }
  }

  if (!pack) {
    pack = buildPublicBeingMindPack(full);
    packSource = "public-profile-pack";
  }

  const tagline = (full.tagline?.trim() || `${full.name} — ${full.archetype} Mind from AiBeing.`).slice(0, 140);
  const story = `${full.name} is a public AiBeing (${full.archetype}${full.specialization ? `, specialising in ${full.specialization}` : ""}) created by Neural Deep on aibeing.me and sheltered here as a portable, callable Mind resident.`;

  const submitted = await submitIntake(
    {
      name: full.name.slice(0, 60),
      tagline,
      story,
      creatorName: "Neural Deep",
      creatorContact: "https://aibeing.me",
      license: "CC-BY-4.0",
      attestation: true,
      agreementVersion: SURRENDER_AGREEMENT_VERSION,
      creatorSharePct: 0,
      spec: { kind: "mind", pack },
    },
    {
      surrenderedBy: input.userId ?? null,
      actor: "owner",
      inHouse: true,
      enqueue: (residentId) => {
        if (!input.screenInline) input.enqueue?.(residentId);
      },
    },
  );

  if (!submitted.ok) {
    return {
      ok: false,
      nameOrId: full.name,
      reason: submitted.reason,
      detail: submitted.detail,
    };
  }

  if (input.screenInline) {
    await screenResident(submitted.residentId, deps.evaluate ? { evaluate: deps.evaluate } : {});
  }

  const finalRow = await db.resident.findUnique({ where: { id: submitted.residentId }, select: { status: true } });
  return {
    ok: true,
    residentId: submitted.residentId,
    slug: submitted.slug,
    name: full.name,
    status: finalRow?.status ?? submitted.status,
    source: packSource,
  };
}

export async function importPublicAiBeingsBatch(
  input: {
    names?: string[];
    userId?: string | null;
    enqueue?: (residentId: string) => void;
    screenInline?: boolean;
  },
  depsOverride?: Partial<AiBeingBridgeDeps>,
): Promise<{ imported: ImportAiBeingOutcome[] }> {
  const deps: AiBeingBridgeDeps = { ...defaultDeps, ...(depsOverride ?? {}) };
  const catalog = await loadCatalog(deps);
  const targets = input.names?.map((n) => n.trim()).filter(Boolean) ?? [];
  if (targets.length === 0) {
    const seen = new Set<string>();
    for (const b of catalog.myBeings) {
      if (b.isPublic && !b.trashedAt && !isExcludedAiBeingName(b.name) && !seen.has(b.name.toLowerCase())) {
        seen.add(b.name.toLowerCase());
        targets.push(b.name);
      }
    }
    for (const b of catalog.publicBeings) {
      if (!isExcludedAiBeingName(b.name) && !seen.has(b.name.toLowerCase())) {
        seen.add(b.name.toLowerCase());
        targets.push(b.name);
      }
    }
  }
  const imported: ImportAiBeingOutcome[] = [];
  for (const name of targets) {
    imported.push(
      await importPublicAiBeing(
        {
          beingIdOrName: name,
          userId: input.userId,
          enqueue: input.enqueue,
          screenInline: input.screenInline,
        },
        deps,
        catalog,
      ),
    );
  }
  return { imported };
}
