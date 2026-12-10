// Local stub (type-check/tests only).
export type AiBeingMindPack = {
  format: "aibeing-mind/1";
  exportedAt?: string;
  source?: {
    beingName?: string;
    archetype?: string;
    specialization?: string | null;
    traits?: string[];
    tagline?: string;
    generation?: number;
    evalScore?: number;
    rubricScore?: number;
    evalCount?: number;
    corpusGraded?: number;
  };
  mind: {
    voiceCard: string;
    rules: string[];
    exemplars?: { owner: string; being: string; note?: string }[];
    memories?: { layer: "profile" | "affect"; content: string; topic: string }[];
  };
};
export type AiBeingSummary = {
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
};
export type MarketPublicBeingStub = {
  id: string;
  name: string;
  archetype: string;
  specialization: string | null;
  tagline: string;
  skills: string[];
  mindGeneration: number;
};
export type MarketListingStub = {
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
export declare function listMyBeings(): Promise<{ beings: AiBeingSummary[]; trashed: AiBeingSummary[]; authenticated: boolean }>;
export declare function getBeing(input: { beingId: string }): Promise<(AiBeingSummary & { skills?: { name: string; level: number }[]; directives?: { instruction: string; isEnabled: boolean }[] }) | null>;
export declare function exportMindPack(input: { beingId: string; includeExemplars?: number[]; includeMemoryIds?: string[] }): Promise<{ ok: true; data: { pack: AiBeingMindPack; filename: string } } | { ok: false; notices?: { title: string; message: string }[] }>;
export declare function listMarketPublicBeings(): Promise<{ beings: MarketPublicBeingStub[] }>;
export declare function browseListings(): Promise<{ listings: MarketListingStub[]; authenticated: boolean }>;
export declare function getListing(input: { listingId: string }): Promise<{ ok: true; data: { listing: MarketListingStub; preview: { voiceCard: string; rules: string[]; traits: string[]; tagline: string; evalCount: number; corpusGraded: number } } } | { ok: false }>;
