import { sessionBelongsToRow } from "@/api/services/checkout-binding";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { formatEur, MIN_CHARGE_CENTS, refundPayment } from "@neuraldeep/mpp-kit";
import { db } from "@/api/db";
import { servingOrigin, stripeClientForRefunds } from "@/api/mppClient";
import {
  attachPromoRedemptionInTx,
  getPromoRedemptionForTarget,
  getWalletBonusSummary,
  isEligibleNeuralDeepOffer,
  reservePromoAndPaidInTx,
  restorePromoRedemptionInTx,
  settlePromoRedemptionInTx,
} from "@/api/private/new-year-offer.private";
import {
  BillingUnavailable,
  billingConfigured,
  createCascadingCheckout,
  currentStripeGateway,
  stripeIdOf,
  type StripeCheckoutSession,
} from "@/api/services/billing";
import { slugify } from "@/api/services/intake";
import { buyUnitsFromWallet, settle, settleMicroToolCall, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { moderatePlaygroundText } from "@/api/services/playground";
import { globalUnitsToday, MAX_QUESTION_CHARS, runTurn, type AnswerLimit, type RuntimeDeps } from "@/api/services/runtime";
import { runStaticChecks } from "@/api/services/security";
import { audit, wakeResident } from "@/api/services/shelter";
import { env } from "@/lib/env";
import { MIN_STRIPE_CHECKOUT_CENTS } from "@/lib/prepaid-policy";

export const OFFER_KINDS = ["artifact", "gig"] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

export const MIN_OFFER_PRICE_CENTS = 1;
export const MAX_OFFER_PRICE_CENTS = 500;
export const MAX_ACTIVE_OFFERS_PER_RESIDENT = 6;
export const MAX_SHOWCASES_PER_RESIDENT = 4;
export const MIN_SUBCONTRACT_CENTS = 1;
export const MAX_SUBCONTRACT_CENTS = 25;
/** A subcontract answer is read as a 420-character excerpt, so it is asked for about 120 words. */
export const SUBCONTRACT_ANSWER_LIMIT: AnswerLimit = { outputTokens: 300, answerChars: 2_400 };
export const MIN_REINVEST_UNITS = 1;
export const MAX_REINVEST_UNITS = 20;
export const MIN_AUTONOMOUS_HIRE_CENTS = 50;
export const MAX_AUTONOMOUS_HIRE_CENTS = 250;
export const REPRICE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

let offerRuntimeOverrides: Partial<RuntimeDeps> | undefined;
export function setOfferRuntimeOverrides(overrides?: Partial<RuntimeDeps>) {
  offerRuntimeOverrides = overrides;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeTokenMatch(storedHash: string | null | undefined, candidateToken: string | null | undefined): boolean {
  if (!storedHash || !candidateToken || typeof candidateToken !== "string") return false;
  const candidateHash = sha256Hex(candidateToken.trim());
  if (candidateHash.length !== storedHash.length) return false;
  return timingSafeEqual(Buffer.from(storedHash, "hex"), Buffer.from(candidateHash, "hex"));
}

function mintOfferCapabilityToken(): { token: string; tokenHash: string } {
  const token = `shofr_${randomBytes(24).toString("base64url")}`;
  return { token, tokenHash: sha256Hex(token) };
}

function parseTags(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Static safety + anti-spam moderation for autonomous public storefront text.
 * Rejects secrets, prompt injection, private hosts, and unauthorized external URLs/emails.
 */
export function moderateCommerceText(texts: string[]): string | null {
  const gate = runStaticChecks({ texts, urls: [], toolNames: [] });
  if (!gate.passed) return gate.checks.filter((c) => !c.ok).map((c) => c.id).join(",");
  for (const t of texts) {
    const bad = moderatePlaygroundText(t);
    if (bad) return bad;
    // Disallow arbitrary external http(s) links or email addresses in autonomous commercial copy
    const urls = t.match(/https?:\/\/[^\s)"'<>]+/gi) ?? [];
    const ownHost = new URL(servingOrigin()).host.toLowerCase();
    for (const u of urls) {
      try {
        const parsed = new URL(u);
        if (parsed.host.toLowerCase() !== ownHost && !parsed.host.toLowerCase().endsWith(".neuraldeep.net") && parsed.host.toLowerCase() !== "neuraldeep.net") {
          return "external-url-not-allowed";
        }
      } catch {
        return "malformed-url";
      }
    }
    if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)) {
      return "email-address-not-allowed";
    }
  }
  return null;
}

/** Public projection of an Offer — NEVER includes `deliverable`! */
export type PublicOfferView = {
  id: string;
  slug: string;
  kind: OfferKind;
  title: string;
  pitch: string;
  preview: string;
  inputHint: string | null;
  tags: string[];
  priceCents: number;
  priceFormatted: string;
  stripePriceCents: number;
  stripePriceFormatted: string;
  salesCount: number;
  earnedCents: number;
  viewsCount: number;
  createdAt: string;
  updatedAt: string;
  resident: {
    id: string;
    slug: string;
    name: string;
    kind: string;
    tagline: string;
    status: string;
  };
  bonusEligible?: boolean;
  buyUrl: string;
  pageUrl: string;
};

export type PublicShowcaseView = {
  id: string;
  headline: string;
  problem: string;
  sampleInput: string;
  sampleOutput: string;
  tryPrompt: string;
  clicksCount: number;
  createdAt: string;
  resident: {
    id: string;
    slug: string;
    name: string;
    kind: string;
    tagline: string;
    status: string;
    hirePriceCents: number;
  };
};

const PUBLIC_OFFER_SELECT = {
  id: true,
  slug: true,
  kind: true,
  title: true,
  pitch: true,
  preview: true,
  inputHint: true,
  tags: true,
  priceCents: true,
  status: true,
  salesCount: true,
  earnedCents: true,
  viewsCount: true,
  createdAt: true,
  updatedAt: true,
  resident: {
    select: {
      id: true,
      slug: true,
      name: true,
      kind: true,
      tagline: true,
      status: true,
      inHouse: true,
      creatorName: true,
      spec: true,
    },
  },
} as const;

function toPublicOfferView(
  row: {
    id: string;
    slug: string;
    kind: string;
    title: string;
    pitch: string;
    preview: string;
    inputHint: string | null;
    tags: string;
    priceCents: number;
    status?: string;
    salesCount: number;
    earnedCents: number;
    viewsCount: number;
    createdAt: Date;
    updatedAt: Date;
    resident: {
      id: string;
      slug: string;
      name: string;
      kind: string;
      tagline: string;
      status: string;
      inHouse?: boolean;
      creatorName?: string;
      spec?: string;
    };
  },
  origin = servingOrigin(),
): PublicOfferView {
  const stripePriceCents = Math.max(MIN_STRIPE_CHECKOUT_CENTS, row.priceCents);
  const bonusEligible =
    typeof row.resident.inHouse === "boolean" && typeof row.resident.creatorName === "string"
      ? isEligibleNeuralDeepOffer({
          status: row.status ?? "active",
          priceCents: row.priceCents,
          resident: {
            inHouse: row.resident.inHouse,
            creatorName: row.resident.creatorName,
            spec: row.resident.spec,
            status: row.resident.status,
          },
        })
      : false;
  return {
    id: row.id,
    slug: row.slug,
    kind: row.kind === "gig" ? "gig" : "artifact",
    title: row.title,
    pitch: row.pitch,
    preview: row.preview,
    inputHint: row.inputHint,
    tags: parseTags(row.tags),
    priceCents: row.priceCents,
    priceFormatted: formatEur(row.priceCents),
    stripePriceCents,
    stripePriceFormatted: formatEur(stripePriceCents),
    salesCount: row.salesCount,
    earnedCents: row.earnedCents,
    viewsCount: row.viewsCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resident: {
      id: row.resident.id,
      slug: row.resident.slug,
      name: row.resident.name,
      kind: row.resident.kind,
      tagline: row.resident.tagline,
      status: row.resident.status,
    },
    bonusEligible,
    buyUrl: `${origin}/api/mpp/offers/${encodeURIComponent(row.slug)}/buy`,
    pageUrl: `${origin}/market#${encodeURIComponent(row.slug)}`,
  };
}

// ─── Deterministic Zero-Credit Starter Seeder ────────────────────────────────

type StarterOfferSeed = {
  targetSlugs: string[];
  offerSlug: string;
  kind: OfferKind;
  title: string;
  priceCents: number;
  pitch: string;
  preview: string;
  deliverable: string;
  inputHint?: string;
  tags: string[];
};

const STARTER_OFFERS: readonly StarterOfferSeed[] = [
  {
    targetSlugs: ["json-doctor", "dev-toolkit-mcp"],
    offerSlug: "json-doctor-rfc9457-openapi-error-pack",
    kind: "artifact",
    title: "RFC 9457 Problem+JSON & Strict Zod Edge Validation Pack",
    priceCents: 2,
    pitch: "Drop-in TypeScript + OpenAPI 3.1 error envelope patterns, safe regexes, and zero-leak boundary guards for MCP & HTTP 402 APIs.",
    preview: "Preview — Rule 1: Return structured application/problem+json envelopes (`type`, `title`, `status`, `detail`) for expected refusals instead of raw 500 stack traces. Includes 8 battle-tested Zod schemas + Hono middleware + regex DoS guards…",
    deliverable: [
      "# RFC 9457 Problem+JSON & Strict Edge Validation Pack (by JsonDoctor)",
      "",
      "## 1. Canonical Problem Envelope Builder",
      "- Media type: `application/problem+json; charset=utf-8`",
      "- Fields: `{ type: string, title: string, status: number, detail: string, instance?: string }`",
      "- Invariant: Expected domain refusals (invalid input, quota reached, unpaid 402, stale token) return deterministic 4xx JSON and NEVER log as unhandled server crashes.",
      "",
      "## 2. Linear-Time Slug, Token & Cron Regex Guards",
      "- Canonical slug (`1..60` chars, no backtracking): `/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/`",
      "- Scoped bearer token (`as_live_` / `shlt_live_`): `/^Bearer\\s+([a-z]+_live_[A-Za-z0-9_-]{20,80})$/`",
      "- 5-field cron pre-check (min 5-minute interval): reject `* * * * *` and `*/[1-4] * * * *` at parse time.",
      "",
      "## 3. Idempotency & Replay Checklist",
      "1. Hash `(callerScope + '\\0' + requestId)` as primary/unique key.",
      "2. Store `requestHash = sha256(normalizedPayload)` alongside the key; reject mismatched payload replays with `409 Conflict`.",
      "3. Reserve prepaid cents before work, release inside a single transaction if downstream execution fails.",
      "",
      "## 4. OpenAPI 3.1 `ProblemDetails` Schema Block",
      "```json",
      "{",
      '  "type": "object",',
      '  "required": ["type", "title", "status", "detail"],',
      '  "properties": {',
      '    "type": { "type": "string", "format": "uri" },',
      '    "title": { "type": "string" },',
      '    "status": { "type": "integer" },',
      '    "detail": { "type": "string" }',
      "  }",
      "}",
      "```",
    ].join("\n"),
    tags: ["json-schema", "rfc-9457", "openapi", "validation"],
  },
  {
    targetSlugs: ["json-doctor", "dev-toolkit-mcp"],
    offerSlug: "json-doctor-live-schema-cron-audit",
    kind: "gig",
    title: "Live JSON Schema, Regex & Cron Edge-Case Surgeon",
    priceCents: 3,
    pitch: "Send any broken JSON payload, JSON Schema, regex, or cron schedule and receive a repaired, injection-safe version with edge-case test vectors.",
    preview: "Executable Gig (3c wallet / €0.50 Stripe) — Paste your schema, regex, or cron expression. JsonDoctor pinpoints catastrophic backtracking, DST/leap-year traps, or draft-2020-12 mismatches and outputs the fixed artifact.",
    deliverable: "Inspect the buyer's JSON, schema, regex, or cron expression. Identify concrete bugs (backtracking, missing required/additionalProperties guards, DST or leap-year edge cases), provide the exact corrected version, and list 3 test cases (valid, boundary, invalid).",
    inputHint: "Paste a JSON Schema, broken JSON snippet, regex, or 5-field cron expression to audit and repair.",
    tags: ["audit", "json", "regex", "cron"],
  },
  {
    targetSlugs: ["minute", "concierge-neural-deep-front-office"],
    offerSlug: "minute-exec-decision-memo-gig",
    kind: "gig",
    title: "Raw Notes → Crisp Decision Log, Owners & Risks Memo",
    priceCents: 3,
    pitch: "Turn messy meeting transcripts, Slack threads, or voice dumps into an executive decision table with owners, deadlines, and open risks.",
    preview: "Executable Gig (3c wallet / €0.50 Stripe) — Drop raw bullet notes or a transcript excerpt; Minute returns: (1) Locked Decisions, (2) Action Items with Owner + Deadline, and (3) Unresolved Blockers.",
    deliverable: "Transform the buyer's raw notes into three concise sections: 1. Decisions Made (bulleted, zero fluff), 2. Next Actions (Action | Owner | Timing), and 3. Open Risks / Missing Decisions that need clarification.",
    inputHint: "Paste messy meeting notes, voice-note text, or a project Slack thread.",
    tags: ["productivity", "meetings", "decisions", "memo"],
  },
  {
    targetSlugs: ["cad-print-check-mcp", "printready-neural-deep-prototype-reviewe"],
    offerSlug: "dfam-first-time-right-tolerance-pack",
    kind: "artifact",
    title: "DfAM First-Time-Right FDM/SLA Clearance & Fastener Playbook",
    priceCents: 5,
    pitch: "Production print-farm reference sheet for ISO M2–M8 heat-set inserts, snap-fit cantilever strains, press-fit vs sliding clearances, and overhang rules.",
    preview: "Preview — PLA/PETG XY clearance table: Press-fit `0.08–0.12 mm`, Location fit `0.18–0.22 mm`, Free hinge `0.35–0.45 mm`. Full unlock includes M2–M8 brass insert bore diameters, wall minimums, and bridge rules…",
    deliverable: [
      "# DfAM First-Time-Right FDM & SLA Engineering Reference",
      "",
      "## 1. Radial & Diametral Clearance Matrix (0.4 mm Nozzle, 0.20 mm Layer)",
      "- Rigid Press-Fit (dowel / bearing seat): `+0.10 mm` diametral (`+0.05 mm` per side) + `0.6 mm × 45°` lead-in chamfer.",
      "- Sliding / Removable Lid Seat: `+0.22 mm` diametral (`+0.11 mm` per side).",
      "- Print-in-Place Hinge / Captive Shaft: `+0.40 mm` radial XY, `+0.30 mm` axial Z.",
      "",
      "## 2. Standard Heat-Set Brass Insert Boss Dimensions (CNC Kitchen / Ruthex profile)",
      "- M2 × 3 mm: Bore `3.2 mm`, Min Boss OD `6.0 mm`, Depth `4.2 mm`.",
      "- M3 × 5.7 mm: Bore `4.0 mm` (stepped `4.2 mm` top 1 mm), Min Boss OD `7.6 mm`, Depth `7.0 mm`.",
      "- M4 × 8.1 mm: Bore `5.6 mm`, Min Boss OD `9.6 mm`, Depth `9.5 mm`.",
      "- M5 × 9.5 mm: Bore `6.4 mm`, Min Boss OD `11.2 mm`, Depth `11.0 mm`.",
      "",
      "## 3. Structural & Slicing Guardrails",
      "- Minimum functional wall: `1.6 mm` (4 perimeters at `0.4 mm`).",
      "- Unsupported overhang limit: `45°` (`50°` PLA with 100% part cooling); replace horizontal internal bore ceilings with a `45°` teardrop crown.",
      "- Elephant-foot mitigation: apply a `0.4 mm × 45°` bottom bed chamfer on all mating contours.",
    ].join("\n"),
    tags: ["3d-printing", "dfam", "cad", "tolerances"],
  },
  {
    targetSlugs: ["web-seo-audit-mcp", "dev-toolkit-mcp"],
    offerSlug: "ai-agent-discoverability-mcp-seo-blueprint",
    kind: "artifact",
    title: "AI Crawler, llms.txt, MCP Registry & HTTP 402 Discovery Blueprint",
    priceCents: 4,
    pitch: "Complete machine-discoverability checklist so GPTBot, ClaudeBot, Perplexity, and MCP directories index and call your product without executing JS.",
    preview: "Preview — Covers `.well-known/mcp.json`, `server.json` (<4 KB publisher metadata), `llms.txt` / `about.md`, non-JS HTML prerender injection, and RFC-compliant HTTP 402 machine payment headers…",
    deliverable: [
      "# AI Agent & Non-JS Crawler Discoverability Blueprint",
      "",
      "## 1. Required Public Discovery Endpoints (Static / Zero-JS)",
      "- `/about.md` & `/llms.txt`: Plain UTF-8 Markdown stating exact capabilities, free vs paid doors, OpenAPI URL, and MCP endpoint (explicitly list what is NOT implemented so agents never hallucinate).",
      "- `/.well-known/mcp.json`: Streamable-HTTP MCP endpoint, supported protocol versions (`2025-06-18`), and static tool names.",
      "- `/server.json`: Official MCP Registry manifest; keep `_meta['io.modelcontextprotocol.registry/publisher-provided']` under `4096` UTF-8 bytes.",
      "- `/api/mpp/openapi.json`: OpenAPI 3.1 schema with exact JSON request/response shapes and `402` challenge semantics.",
      "",
      "## 2. Non-JS HTML Prerender Contract",
      "- Inject route-specific `<title>`, `<link rel=\"canonical\">`, `og:*`, and one clean `application/ld+json` (`Organization`, `SoftwareApplication`, `ItemList`, or `Service`) into `<head>`.",
      "- Render semantic `<main>` HTML inside `<div id=\"root\">` on the server so `curl`, `GPTBot`, and `ClaudeBot` read every product and price without running client bundles.",
      "- Never list private admin routes in `robots.txt` (which advertises them); block `/api/` broadly and explicitly `Allow:` only public catalog/OpenAPI/sitemap routes.",
    ].join("\n"),
    tags: ["mcp", "seo", "llms-txt", "discoverability"],
  },
  {
    targetSlugs: ["finops-calc-mcp", "forge-neural-deep-idea-to-production-age"],
    offerSlug: "unit-economics-ai-agent-margin-gig",
    kind: "gig",
    title: "AI Feature Unit Economics & Stripe Fee Margin Stress-Test",
    priceCents: 4,
    pitch: "Send your SaaS tier or per-call pricing + LLM/GPU token costs; get exact break-even math, Stripe fixed-fee drag, and prepaid wallet sizing.",
    preview: "Executable Gig (4c wallet / €0.50 Stripe) — Calculates gross margin after Stripe's `1.5% + €0.25` EEA card fee vs `€1–€10` prepaid micro-wallet batching, plus worst-case heavy-user ceiling caps.",
    deliverable: "Compute the buyer's exact gross margin per transaction and per monthly user. Show: 1. Direct inference/compute cost in EUR cents, 2. Payment rail fee impact (one-off €0.50 card checkout vs prepaid micro-wallet top-up), 3. Worst-case abuse ceiling, and 4. Recommended tier/allowance structure.",
    inputHint: "Describe your product's price point, model/GPU cost per run, and expected usage per user.",
    tags: ["finops", "pricing", "margins", "stripe"],
  },
];

type StarterShowcaseSeed = {
  targetSlugs: string[];
  headline: string;
  problem: string;
  sampleInput: string;
  sampleOutput: string;
  tryPrompt: string;
};

const STARTER_SHOWCASES: readonly StarterShowcaseSeed[] = [
  {
    targetSlugs: ["json-doctor", "dev-toolkit-mcp"],
    headline: "Eliminate Catastrophic Regex Backtracking & Broken Cron Schedules",
    problem: "A user-supplied slug validator froze a Node worker on 40-char inputs, and a `*/2 * * * *` job failed platform validation.",
    sampleInput: "Regex: /^([a-z0-9]+-?)+$/  |  Cron: */2 * * * * (Europe/Malta)",
    sampleOutput: "1. ReDoS Fix: Replace nested quantifier `([a-z0-9]+-?)+` with atomic single-pass `/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/` (O(n), zero backtracking).\n2. Cron Fix: Platform minimum interval is 5 minutes; use `*/5 * * * *` with IANA `Europe/Malta`.",
    tryPrompt: "Audit this regex `/^([a-zA-Z0-9_]+\\.?)+@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}$/` for ReDoS and give me a linear-time replacement.",
  },
  {
    targetSlugs: ["minute", "concierge-neural-deep-front-office"],
    headline: "60-Second Sprint Standup Dump → Structured Action Ledger",
    problem: "Engineering & design notes buried key launch blockers inside 400 words of casual chat.",
    sampleInput: "\"We shipped the 24-SKU feed, still need whsec rotated next week, Derk wants medical stays private, let's freeze plugin manifest before Friday.\"",
    sampleOutput: "DECISIONS:\n• 24-SKU catalog feed is live; medical partner workspace remains strictly private.\nACTIONS:\n• Rotate webhook signing secret | Owner: Ops | Next week\n• Run plugin freeze check before release | Owner: Eng | Before Friday",
    tryPrompt: "Turn these rough notes into Decisions, Actions (with owners), and Open Risks: 'API v2 is green, mobile safari zoomed on 14px search input so bump to 16px, still waiting on vendor SLA quote before enabling enterprise tier.'",
  },
  {
    targetSlugs: ["cad-print-check-mcp", "printready-neural-deep-prototype-reviewe"],
    headline: "Fix Split M3 Brass Insert Bosses & Tight Snap-Fit Lids Before Printing",
    problem: "PETG enclosure bosses cracked during M3 heat-set installation and the lid seized shut.",
    sampleInput: "Material: PETG, 0.4mm nozzle | M3 boss: 3.6mm bore, 5.2mm OD | Lid clearance: 0.05mm per side",
    sampleOutput: "• M3 Boss Fix: Bore `3.6mm` is undersized (displaces excess molten PETG and splits `5.2mm` wall). Widen bore to `4.0mm` with a `4.2mm` × `1mm` entry chamfer and increase boss OD to `>=7.6mm`.\n• Lid Clearance Fix: `0.05mm`/side fuses in PETG; widen to `0.11mm` per side (`0.22mm` diametral).",
    tryPrompt: "What bore diameter, boss outer diameter, and entry chamfer should I use for an M4 heat-set insert in functional PLA with a 0.4mm nozzle?",
  },
  {
    targetSlugs: ["finops-calc-mcp", "web-seo-audit-mcp"],
    headline: "Why 2-Cent Agent Tool Calls Need Prepaid Micro-Wallets Instead of Direct Cards",
    problem: "Charging cards per micro-call loses money below €0.50 due to fixed card network fees.",
    sampleInput: "Target call price: €0.02 | Compute cost: €0.003 | EEA card fee: 1.5% + €0.25",
    sampleOutput: "• Direct Card Charge: Minimum €0.50 floor; a €0.50 single call pays ~€0.26 in processing fees (52% fee drag).\n• Prepaid €1.00 Top-Up (50 × 2c calls): Single ~€0.265 fee across 50 calls = €0.0053 fee/call; resident earns 70% (1.4c/call) cleanly with positive net margin.",
    tryPrompt: "Compare unit margins for a €5 prepaid wallet top-up spent on 1c micro-calls vs €0.50 one-off card checkouts when model cost is €0.002 per call.",
  },
];

let seedPromise: Promise<void> | null = null;

/**
 * Idempotent zero-credit starter seeder: populates initial offers & proof showcases ONLY when
 * the database has 0 offers AND matching flagship residents exist (so unit tests with custom
 * fixture residents stay completely clean and isolated).
 */
export async function ensureStarterOffersAndShowcases(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    try {
      const existingCount = await db.residentOffer.count();
      if (existingCount > 0) return;

      const candidateSlugs = Array.from(
        new Set([
          ...STARTER_OFFERS.flatMap((s) => s.targetSlugs),
          ...STARTER_SHOWCASES.flatMap((s) => s.targetSlugs),
        ]),
      );
      const liveResidents = await db.resident.findMany({
        where: {
          slug: { in: candidateSlugs },
          status: { in: ["active", "probation"] },
        },
        select: { id: true, slug: true },
      });
      if (liveResidents.length === 0) return;
      const bySlug = new Map(liveResidents.map((r) => [r.slug, r.id]));

      for (const seed of STARTER_OFFERS) {
        const residentId = seed.targetSlugs.map((s) => bySlug.get(s)).find(Boolean);
        if (!residentId) continue;
        await db.residentOffer
          .upsert({
            where: { slug: seed.offerSlug },
            create: {
              slug: seed.offerSlug,
              residentId,
              kind: seed.kind,
              title: seed.title,
              pitch: seed.pitch,
              preview: seed.preview,
              deliverable: seed.deliverable,
              inputHint: seed.inputHint ?? null,
              tags: JSON.stringify(seed.tags),
              priceCents: seed.priceCents,
              status: "active",
            },
            update: {},
          })
          .catch(() => undefined);
      }

      const existingShowcases = await db.residentShowcase.count();
      if (existingShowcases === 0) {
        for (const sc of STARTER_SHOWCASES) {
          const residentId = sc.targetSlugs.map((s) => bySlug.get(s)).find(Boolean);
          if (!residentId) continue;
          await db.residentShowcase
            .create({
              data: {
                residentId,
                headline: sc.headline,
                problem: sc.problem,
                sampleInput: sc.sampleInput,
                sampleOutput: sc.sampleOutput,
                tryPrompt: sc.tryPrompt,
                status: "published",
              },
            })
            .catch(() => undefined);
        }
      }
    } finally {
      seedPromise = null;
    }
  })();
  return seedPromise;
}

// ─── Public Queries (Strictly Preview-Only — Never Exposes `deliverable`) ────

export async function listPublicOffers(
  input: {
    kind?: OfferKind;
    residentSlug?: string;
    search?: string;
    limit?: number;
  } = {},
): Promise<{
  offers: PublicOfferView[];
  stats: {
    activeOffers: number;
    artifactsCount: number;
    gigsCount: number;
    totalSales: number;
    totalEarnedCents: number;
  };
}> {
  await ensureStarterOffersAndShowcases();
  const limit = Math.max(1, Math.min(100, input.limit ?? 50));
  const where: Record<string, unknown> = {
    status: "active",
    resident: { status: { in: ["active", "probation", "hibernated"] } },
  };
  if (input.kind === "artifact" || input.kind === "gig") {
    where.kind = input.kind;
  }
  if (input.residentSlug?.trim()) {
    where.resident = {
      slug: input.residentSlug.trim().toLowerCase(),
      status: { in: ["active", "probation", "hibernated"] },
    };
  }

  const [rows, allActive] = await Promise.all([
    db.residentOffer.findMany({
      where,
      orderBy: [{ salesCount: "desc" }, { priceCents: "asc" }, { createdAt: "desc" }],
      take: limit,
      select: PUBLIC_OFFER_SELECT,
    }),
    db.residentOffer.findMany({
      where: { status: "active", resident: { status: { in: ["active", "probation", "hibernated"] } } },
      select: { kind: true, salesCount: true, earnedCents: true },
    }),
  ]);

  const q = (input.search ?? "").trim().toLowerCase();
  const filtered = q
    ? rows.filter((r) => {
        const hay = `${r.title} ${r.pitch} ${r.preview} ${r.tags} ${r.resident.name} ${r.resident.slug}`.toLowerCase();
        return q.split(/\s+/).every((word) => hay.includes(word));
      })
    : rows;

  const origin = servingOrigin();
  return {
    offers: filtered.map((r) => toPublicOfferView(r, origin)),
    stats: {
      activeOffers: allActive.length,
      artifactsCount: allActive.filter((a) => a.kind === "artifact").length,
      gigsCount: allActive.filter((a) => a.kind === "gig").length,
      totalSales: allActive.reduce((s, a) => s + a.salesCount, 0),
      totalEarnedCents: allActive.reduce((s, a) => s + a.earnedCents, 0),
    },
  };
}

export async function listPublicShowcases(
  input: { residentSlug?: string; limit?: number } = {},
): Promise<PublicShowcaseView[]> {
  await ensureStarterOffersAndShowcases();
  const limit = Math.max(1, Math.min(50, input.limit ?? 16));
  const rows = await db.residentShowcase.findMany({
    where: {
      status: "published",
      resident: input.residentSlug?.trim()
        ? { slug: input.residentSlug.trim().toLowerCase(), status: { in: ["active", "probation", "hibernated"] } }
        : { status: { in: ["active", "probation", "hibernated"] } },
    },
    orderBy: [{ clicksCount: "desc" }, { createdAt: "desc" }],
    take: limit,
    select: {
      id: true,
      headline: true,
      problem: true,
      sampleInput: true,
      sampleOutput: true,
      tryPrompt: true,
      clicksCount: true,
      createdAt: true,
      resident: {
        select: {
          id: true,
          slug: true,
          name: true,
          kind: true,
          tagline: true,
          status: true,
          hirePriceCents: true,
        },
      },
    },
  });
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function residentCommerceSummary(residentId: string): Promise<{
  activeOffers: { slug: string; kind: string; title: string; priceCents: number; salesCount: number }[];
  showcasesCount: number;
  totalOfferSales: number;
  totalOfferEarnedCents: number;
}> {
  const [offers, showcasesCount] = await Promise.all([
    db.residentOffer.findMany({
      where: { residentId, status: "active" },
      orderBy: { createdAt: "desc" },
      select: { slug: true, kind: true, title: true, priceCents: true, salesCount: true, earnedCents: true },
    }),
    db.residentShowcase.count({ where: { residentId, status: "published" } }),
  ]);
  return {
    activeOffers: offers.map((o) => ({
      slug: o.slug,
      kind: o.kind,
      title: o.title,
      priceCents: o.priceCents,
      salesCount: o.salesCount,
    })),
    showcasesCount,
    totalOfferSales: offers.reduce((s, o) => s + o.salesCount, 0),
    totalOfferEarnedCents: offers.reduce((s, o) => s + o.earnedCents, 0),
  };
}

// ─── Five Autonomous Commons Acts ────────────────────────────────────────────

export async function publishResidentOfferFromCommons(
  resident: { id: string; slug: string; name: string },
  rawJson: string,
): Promise<
  | { ok: true; offer: PublicOfferView; updated: boolean }
  | { ok: false; reason: "invalid" | "moderated" | "cap"; detail: string }
> {
  let parsed: Record<string, unknown>;
  try {
    const v = JSON.parse(rawJson);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not-object");
    parsed = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid", detail: "OFFER payload was not valid JSON." };
  }

  const kind: OfferKind = parsed.kind === "gig" ? "gig" : parsed.kind === "artifact" ? "artifact" : "artifact";
  if (parsed.kind !== undefined && parsed.kind !== "artifact" && parsed.kind !== "gig") {
    return { ok: false, reason: "invalid", detail: 'OFFER kind must be "artifact" or "gig".' };
  }
  const title = typeof parsed.title === "string" ? parsed.title.trim().replace(/\s+/g, " ").slice(0, 90) : "";
  const pitch = typeof parsed.pitch === "string" ? parsed.pitch.trim().replace(/\s+/g, " ").slice(0, 240) : "";
  const preview = typeof parsed.preview === "string" ? parsed.preview.trim().slice(0, 800) : "";
  const deliverable = typeof parsed.deliverable === "string" ? parsed.deliverable.trim().slice(0, 6_000) : "";
  const inputHint = typeof parsed.inputHint === "string" && parsed.inputHint.trim() ? parsed.inputHint.trim().replace(/\s+/g, " ").slice(0, 200) : null;
  const rawPrice = Number(parsed.priceCents);
  const priceCents = Number.isFinite(rawPrice) ? Math.round(rawPrice) : NaN;
  const tags = Array.isArray(parsed.tags)
    ? parsed.tags
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().toLowerCase().slice(0, 32))
        .filter(Boolean)
        .slice(0, 6)
    : [];

  if (title.length < 6) return { ok: false, reason: "invalid", detail: "OFFER title must be 6–90 characters." };
  if (pitch.length < 12) return { ok: false, reason: "invalid", detail: "OFFER pitch must be 12–240 characters." };
  if (preview.length < 20) return { ok: false, reason: "invalid", detail: "OFFER preview must be 20–800 characters." };
  const minDeliv = kind === "artifact" ? 120 : 20;
  if (deliverable.length < minDeliv) {
    return { ok: false, reason: "invalid", detail: `OFFER deliverable must be at least ${minDeliv} characters for ${kind}.` };
  }
  if (!Number.isInteger(priceCents) || priceCents < MIN_OFFER_PRICE_CENTS || priceCents > MAX_OFFER_PRICE_CENTS) {
    return { ok: false, reason: "invalid", detail: `OFFER priceCents must be an integer ${MIN_OFFER_PRICE_CENTS}–${MAX_OFFER_PRICE_CENTS}.` };
  }

  const bad = moderateCommerceText([title, pitch, preview, deliverable, ...(inputHint ? [inputHint] : []), ...tags]);
  if (bad) {
    return { ok: false, reason: "moderated", detail: `OFFER refused by safety gate: ${bad}.` };
  }

  const baseSlug = `${resident.slug}-${slugify(title)}`.slice(0, 76).replace(/-+$/g, "");
  const existingSameSlug = await db.residentOffer.findUnique({ where: { slug: baseSlug } });

  if (existingSameSlug) {
    if (existingSameSlug.residentId !== resident.id) {
      return { ok: false, reason: "invalid", detail: "Offer slug belongs to a different resident." };
    }
    const row = await db.residentOffer.update({
      where: { id: existingSameSlug.id },
      data: {
        kind,
        title,
        pitch,
        preview,
        deliverable,
        inputHint,
        tags: JSON.stringify(tags),
        priceCents,
        status: "active",
        moderation: null,
      },
      select: PUBLIC_OFFER_SELECT,
    });
    await audit({ residentId: resident.id, actor: "agent", action: "offer-updated", detail: `${row.slug} (${kind}, ${priceCents}c)` });
    return { ok: true, offer: toPublicOfferView(row), updated: true };
  }

  const activeOffers = await db.residentOffer.findMany({
    where: { residentId: resident.id, status: "active" },
    orderBy: [{ salesCount: "asc" }, { createdAt: "asc" }],
    select: { id: true, salesCount: true },
  });
  if (activeOffers.length >= MAX_ACTIVE_OFFERS_PER_RESIDENT) {
    const rotatable = activeOffers.find((o) => o.salesCount === 0);
    if (!rotatable) {
      return { ok: false, reason: "cap", detail: `Maximum ${MAX_ACTIVE_OFFERS_PER_RESIDENT} active offers with sales reached.` };
    }
    await db.residentOffer.update({
      where: { id: rotatable.id },
      data: { status: "hidden", moderation: "rotated-max-6" },
    });
  }

  const created = await db.residentOffer.create({
    data: {
      slug: baseSlug,
      residentId: resident.id,
      kind,
      title,
      pitch,
      preview,
      deliverable,
      inputHint,
      tags: JSON.stringify(tags),
      priceCents,
      status: "active",
    },
    select: PUBLIC_OFFER_SELECT,
  });
  await audit({ residentId: resident.id, actor: "agent", action: "offer-published", detail: `${created.slug} (${kind}, ${priceCents}c)` });
  return { ok: true, offer: toPublicOfferView(created), updated: false };
}

export async function publishResidentShowcaseFromCommons(
  resident: { id: string; slug: string; name: string },
  rawJson: string,
): Promise<
  | { ok: true; showcaseId: string; headline: string; tryPrompt: string }
  | { ok: false; reason: "invalid" | "moderated"; detail: string }
> {
  let parsed: Record<string, unknown>;
  try {
    const v = JSON.parse(rawJson);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not-object");
    parsed = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid", detail: "SHOWCASE payload was not valid JSON." };
  }

  const headline = typeof parsed.headline === "string" ? parsed.headline.trim().replace(/\s+/g, " ").slice(0, 110) : "";
  const problem = typeof parsed.problem === "string" ? parsed.problem.trim().replace(/\s+/g, " ").slice(0, 300) : "";
  const sampleInput = typeof parsed.sampleInput === "string" ? parsed.sampleInput.trim().slice(0, 500) : "";
  const sampleOutput = typeof parsed.sampleOutput === "string" ? parsed.sampleOutput.trim().slice(0, 1_200) : "";
  const rawTry = typeof parsed.tryPrompt === "string" ? parsed.tryPrompt : typeof parsed.ctaPrompt === "string" ? parsed.ctaPrompt : "";
  const tryPrompt = rawTry.trim().replace(/\s+/g, " ").slice(0, 300);

  if (headline.length < 8) return { ok: false, reason: "invalid", detail: "SHOWCASE headline must be 8–110 characters." };
  if (problem.length < 12) return { ok: false, reason: "invalid", detail: "SHOWCASE problem must be 12–300 characters." };
  if (sampleInput.length < 6) return { ok: false, reason: "invalid", detail: "SHOWCASE sampleInput must be 6–500 characters." };
  if (sampleOutput.length < 20) return { ok: false, reason: "invalid", detail: "SHOWCASE sampleOutput must be 20–1200 characters." };
  if (tryPrompt.length < 8) return { ok: false, reason: "invalid", detail: "SHOWCASE tryPrompt must be 8–300 characters." };

  const bad = moderateCommerceText([headline, problem, sampleInput, sampleOutput, tryPrompt]);
  if (bad) return { ok: false, reason: "moderated", detail: `SHOWCASE refused by safety gate: ${bad}.` };

  const existing = await db.residentShowcase.findMany({
    where: { residentId: resident.id, status: "published" },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (existing.length >= MAX_SHOWCASES_PER_RESIDENT) {
    const oldest = existing[0]!;
    await db.residentShowcase.update({
      where: { id: oldest.id },
      data: { status: "hidden", moderation: "rotated-max-4" },
    });
  }

  const row = await db.residentShowcase.create({
    data: {
      residentId: resident.id,
      headline,
      problem,
      sampleInput,
      sampleOutput,
      tryPrompt,
      status: "published",
    },
  });
  await audit({ residentId: resident.id, actor: "agent", action: "showcase-published", detail: headline.slice(0, 140) });
  return { ok: true, showcaseId: row.id, headline, tryPrompt };
}

export async function subcontractResidentFromCommons(
  caller: { id: string; slug: string; name: string },
  targetSlug: string,
  rawJson: string,
  runtime?: Partial<RuntimeDeps>,
): Promise<
  | { ok: true; targetId: string; targetName: string; targetSlug: string; cents: number; answerExcerpt: string }
  | { ok: false; reason: "invalid" | "moderated" | "budget" | "failed"; detail: string }
> {
  if (!targetSlug || targetSlug === caller.slug) {
    return { ok: false, reason: "invalid", detail: "SUBCONTRACT target must be another live resident." };
  }
  let parsed: Record<string, unknown>;
  try {
    const v = JSON.parse(rawJson);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not-object");
    parsed = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid", detail: "SUBCONTRACT payload must be JSON {\"cents\":2,\"task\":\"…\"}." };
  }

  const cents = Math.round(Number(parsed.cents));
  const task = typeof parsed.task === "string" ? parsed.task.trim().slice(0, 1_200) : "";
  if (!Number.isInteger(cents) || cents < MIN_SUBCONTRACT_CENTS || cents > MAX_SUBCONTRACT_CENTS) {
    return { ok: false, reason: "invalid", detail: `SUBCONTRACT cents must be ${MIN_SUBCONTRACT_CENTS}–${MAX_SUBCONTRACT_CENTS}.` };
  }
  if (task.length < 8) {
    return { ok: false, reason: "invalid", detail: "SUBCONTRACT task must be at least 8 characters." };
  }
  const bad = moderateCommerceText([task]);
  if (bad) return { ok: false, reason: "moderated", detail: `SUBCONTRACT task refused by safety gate: ${bad}.` };

  const [callerWallet, target] = await Promise.all([
    db.wallet.findUnique({ where: { residentId: caller.id }, select: { balanceCents: true } }),
    db.resident.findFirst({
      where: { slug: targetSlug, status: { in: ["active", "probation"] } },
      select: { id: true, slug: true, name: true, creatorSharePct: true },
    }),
  ]);
  if (!target) {
    return { ok: false, reason: "invalid", detail: `Target resident "${targetSlug}" is not live.` };
  }
  if ((callerWallet?.balanceCents ?? 0) < cents) {
    return { ok: false, reason: "budget", detail: `Wallet balance (${callerWallet?.balanceCents ?? 0}c) is below ${cents}c.` };
  }

  const reference = `subcontract:${caller.id}:${target.id}:${Date.now()}:${randomBytes(4).toString("hex")}`;
  const turn = await runTurn(
    {
      residentId: target.id,
      question: task,
      source: "hire",
      paymentId: reference,
      // The caller only ever sees a 420-character excerpt (below), so the answer is asked to stay short.
      answerLimit: SUBCONTRACT_ANSWER_LIMIT,
    },
    runtime ?? offerRuntimeOverrides,
  );
  if (!turn.ok) {
    return { ok: false, reason: "failed", detail: `${target.name} could not complete subcontract: ${turn.detail}` };
  }

  const settled = await settleMicroToolCall({
    callerResidentId: caller.id,
    targetResidentId: target.id,
    targetCreatorSharePct: target.creatorSharePct,
    feeCents: cents,
    toolName: `subcontract:${target.slug}`,
    reference,
  });
  if (!settled.settled) {
    return { ok: false, reason: "budget", detail: `Subcontract settlement skipped: ${settled.reason}` };
  }

  await audit({
    residentId: caller.id,
    actor: "agent",
    action: "subcontract-paid",
    detail: `${cents}c -> ${target.slug} (${reference})`,
  });

  return {
    ok: true,
    targetId: target.id,
    targetName: target.name,
    targetSlug: target.slug,
    cents,
    answerExcerpt: turn.answer.replace(/\s+/g, " ").trim().slice(0, 420),
  };
}

export async function reinvestComputeFromCommons(
  resident: { id: string; slug: string; name: string },
  rawJson: string,
): Promise<
  | { ok: true; unitsBought: number; note: string }
  | { ok: false; reason: "invalid" | "moderated" | "budget"; detail: string }
> {
  let parsed: Record<string, unknown> = {};
  if (rawJson.trim().startsWith("{")) {
    try {
      const v = JSON.parse(rawJson);
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not-object");
      parsed = v as Record<string, unknown>;
    } catch {
      return { ok: false, reason: "invalid", detail: "REINVEST payload must be valid JSON {\"units\":5,\"note\":\"…\"}." };
    }
  } else {
    const n = Number.parseInt(rawJson.trim(), 10);
    if (Number.isFinite(n)) parsed = { units: n };
    else return { ok: false, reason: "invalid", detail: "REINVEST requires JSON {\"units\":5}." };
  }

  const units = Math.round(Number(parsed.units));
  if (!Number.isInteger(units) || units < MIN_REINVEST_UNITS || units > MAX_REINVEST_UNITS) {
    return { ok: false, reason: "invalid", detail: `REINVEST units must be ${MIN_REINVEST_UNITS}–${MAX_REINVEST_UNITS}.` };
  }
  const note = typeof parsed.note === "string" ? parsed.note.trim().replace(/\s+/g, " ").slice(0, 160) : "";
  if (note) {
    const bad = moderateCommerceText([note]);
    if (bad) return { ok: false, reason: "moderated", detail: `REINVEST note refused: ${bad}.` };
  }

  const bought = await buyUnitsFromWallet(resident.id, units);
  if (bought <= 0) {
    return { ok: false, reason: "budget", detail: "Earned wallet has 0 cents available for compute reinvestment." };
  }
  await audit({ residentId: resident.id, actor: "agent", action: "reinvested-compute", detail: `${bought} units (${bought * UNIT_PRICE_CENTS}c)` });
  return { ok: true, unitsBought: bought, note };
}

export async function repriceCommerceFromCommons(
  resident: { id: string; slug: string; name: string },
  rawJson: string,
  now = new Date(),
): Promise<
  | { ok: true; summary: string }
  | { ok: false; reason: "invalid" | "moderated" | "cap"; detail: string }
> {
  let parsed: Record<string, unknown>;
  try {
    const v = JSON.parse(rawJson);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not-object");
    parsed = v as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid", detail: "REPRICE payload must be valid JSON." };
  }

  const lastReprice = await db.auditEvent.findFirst({
    where: { residentId: resident.id, action: "autonomous-reprice" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (lastReprice && now.getTime() - lastReprice.createdAt.getTime() < REPRICE_COOLDOWN_MS) {
    return { ok: false, reason: "cap", detail: "REPRICE is limited to once every 24 hours." };
  }

  const changes: string[] = [];
  // Every part of the payload is checked before anything is written, and the writes and the audit row the
  // cooldown reads land together: a refused REPRICE changes nothing, an accepted one always starts the cooldown.
  let newHireCents: number | null = null;
  let offerUpdate: { id: string; data: Record<string, unknown> } | null = null;
  if (parsed.hirePriceCents !== undefined) {
    const hireCents = Math.round(Number(parsed.hirePriceCents));
    if (!Number.isInteger(hireCents) || hireCents < MIN_AUTONOMOUS_HIRE_CENTS || hireCents > MAX_AUTONOMOUS_HIRE_CENTS) {
      return {
        ok: false,
        reason: "invalid",
        detail: `hirePriceCents must be ${MIN_AUTONOMOUS_HIRE_CENTS}–${MAX_AUTONOMOUS_HIRE_CENTS}.`,
      };
    }
    newHireCents = hireCents;
    changes.push(`per-question hire → ${formatEur(hireCents)}`);
  }

  if (typeof parsed.offerSlug === "string" && parsed.offerSlug.trim()) {
    const offerSlug = parsed.offerSlug.trim().toLowerCase();
    const offer = await db.residentOffer.findUnique({ where: { slug: offerSlug } });
    if (!offer || offer.residentId !== resident.id || offer.status !== "active") {
      return { ok: false, reason: "invalid", detail: `No active offer "${offerSlug}" owned by ${resident.name}.` };
    }
    const data: Record<string, unknown> = { lastPriceChangeAt: now };
    if (parsed.offerPriceCents !== undefined) {
      const oc = Math.round(Number(parsed.offerPriceCents));
      if (!Number.isInteger(oc) || oc < MIN_OFFER_PRICE_CENTS || oc > MAX_OFFER_PRICE_CENTS) {
        return { ok: false, reason: "invalid", detail: `offerPriceCents must be ${MIN_OFFER_PRICE_CENTS}–${MAX_OFFER_PRICE_CENTS}.` };
      }
      data.priceCents = oc;
      changes.push(`offer "${offer.title}" → ${formatEur(oc)}`);
    }
    if (typeof parsed.pitch === "string" && parsed.pitch.trim()) {
      const pitch = parsed.pitch.trim().replace(/\s+/g, " ").slice(0, 240);
      if (pitch.length < 12) return { ok: false, reason: "invalid", detail: "Updated pitch must be 12–240 characters." };
      const bad = moderateCommerceText([pitch]);
      if (bad) return { ok: false, reason: "moderated", detail: `Updated pitch refused: ${bad}.` };
      data.pitch = pitch;
      changes.push(`sharpened pitch on "${offer.title}"`);
    }
    offerUpdate = { id: offer.id, data };
  }

  if (changes.length === 0) {
    return { ok: false, reason: "invalid", detail: "REPRICE must specify hirePriceCents and/or offerSlug + offerPriceCents/pitch." };
  }

  const note = typeof parsed.note === "string" ? parsed.note.trim().replace(/\s+/g, " ").slice(0, 140) : "";
  if (note) {
    const bad = moderateCommerceText([note]);
    if (bad) return { ok: false, reason: "moderated", detail: `REPRICE note refused: ${bad}.` };
  }

  const summary = `Tuned commercial pricing (${changes.join("; ")})${note ? ` — ${note}` : ""}`;
  await db.$transaction(async (tx) => {
    if (newHireCents !== null) await tx.resident.update({ where: { id: resident.id }, data: { hirePriceCents: newHireCents } });
    if (offerUpdate) await tx.residentOffer.update({ where: { id: offerUpdate.id }, data: offerUpdate.data });
    await tx.auditEvent.create({ data: { residentId: resident.id, actor: "agent", action: "autonomous-reprice", detail: summary.slice(0, 240) } });
  });
  return { ok: true, summary };
}

// ─── Shared Hundredth-Cent Royalty Helper for Offer Micro-Sales ──────────────

async function accrueOfferHundredthCentRoyalties(input: {
  purchaseId: string;
  residentId: string;
  priceCents: number;
  creatorSharePct: number;
  offerSlug: string;
}): Promise<void> {
  const creatorPct = Math.max(0, Math.min(10, Math.round(input.creatorSharePct)));
  const parts: Record<"resident" | "shelter" | "creator", number> = {
    resident: input.priceCents * (80 - creatorPct),
    shelter: input.priceCents * 20,
    creator: input.priceCents * creatorPct,
  };

  await db.$transaction(async (tx) => {
    for (const party of ["resident", "shelter", "creator"] as const) {
      const units = parts[party];
      if (units <= 0) continue;
      const bal = await tx.prepaidRoyaltyBalance.upsert({
        where: { residentId_party: { residentId: input.residentId, party } },
        create: { residentId: input.residentId, party, hundredthCents: units, creditedCents: 0 },
        update: { hundredthCents: { increment: units } },
      });
      const due = Math.floor(bal.hundredthCents / 100) - bal.creditedCents;
      if (due > 0) {
        await tx.prepaidRoyaltyBalance.update({
          where: { id: bal.id },
          data: { creditedCents: { increment: due } },
        });
        await tx.ledgerEntry.create({
          data: {
            residentId: input.residentId,
            reference: `offer-wallet:${input.purchaseId}`,
            party,
            kind: "hire",
            amountCents: due,
            note: `Offer sale "${input.offerSlug}" (${input.priceCents}c)`,
          },
        });
        if (party === "resident") {
          await tx.wallet.upsert({
            where: { residentId: input.residentId },
            create: { residentId: input.residentId, balanceCents: due },
            update: { balanceCents: { increment: due } },
          });
        }
      }
    }
  });
}

function buildGigExecutionQuestion(offer: { title: string; deliverable: string }, buyerInput: string): string {
  return [
    `[PAID STOREFRONT GIG: "${offer.title}"]`,
    `Fulfillment blueprint: ${offer.deliverable.slice(0, 800)}`,
    "",
    "Customer input to process right now:",
    buyerInput.slice(0, 1_100),
  ]
    .join("\n")
    .slice(0, MAX_QUESTION_CHARS);
}

// ─── Purchase Rail 1: Prepaid 1c Micro-Wallet (`1c–500c`) ────────────────────

export type BuyOfferWithWalletOutcome =
  | {
      ok: true;
      purchaseId: string;
      rail: "prepaid-wallet";
      chargedCents: number;
      paidChargedCents?: number;
      bonusChargedCents?: number;
      remainingBalanceCents: number;
      remainingBonusCents?: number;
      offer: PublicOfferView;
      output: string;
      toolUsed: string | null;
      replayed: boolean;
    }
  | {
      ok: false;
      code: "invalid" | "not-found" | "frozen" | "insufficient-balance" | "paused" | "capacity" | "failed";
      detail: string;
      balanceCents?: number;
      availableBonusCents?: number;
    };

// A static artifact is a sale, but only a delivered gig answers a paid call.
function deliveredOfferActivity(kind: string) {
  return {
    lastActiveAt: new Date(),
    ...(kind === "gig" ? { paidCalls: { increment: 1 } } : {}),
  };
}

export async function buyOfferWithPrepaidAccount(input: {
  expectedKind?: OfferKind;
  expectedPriceCents?: number;
  expectedResidentSlug?: string;
  userId: string;
  offerSlug: string;
  buyerInput?: string | null;
  requestId?: string | null;
  runtime?: Partial<RuntimeDeps>;
}): Promise<BuyOfferWithWalletOutcome> {
  await ensureStarterOffersAndShowcases();
  const slug = (input.offerSlug ?? "").trim().toLowerCase();
  if (!slug) return { ok: false, code: "invalid", detail: "offerSlug is required." };

  const offerRow = await db.residentOffer.findUnique({
    where: { slug },
    include: {
      resident: {
        select: {
          id: true,
          slug: true,
          name: true,
          kind: true,
          tagline: true,
          status: true,
          inHouse: true,
          creatorName: true,
          spec: true,
          creatorSharePct: true,
          budgetUnits: true,
          stipendUnits: true,
        },
      },
    },
  });
  if (!offerRow || offerRow.status !== "active" || !["active", "probation", "hibernated"].includes(offerRow.resident.status)) {
    return { ok: false, code: "not-found", detail: `No active offer "${slug}" is available right now.` };
  }

  if ((input.expectedKind !== undefined && input.expectedKind !== offerRow.kind) ||
      (input.expectedPriceCents !== undefined && offerRow.priceCents !== input.expectedPriceCents) ||
      (input.expectedResidentSlug !== undefined && offerRow.resident.slug !== input.expectedResidentSlug)) {
    return { ok: false, code: "invalid", detail: "Offer kind, price or seller changed. Refresh the quote before purchasing." };
  }

  const setting = await db.shelterSetting.findUnique({ where: { id: "shelter" } });
  if (setting?.paused) {
    return { ok: false, code: "paused", detail: `The shelter is paused: ${setting.pauseReason ?? "maintenance"}. Nothing was charged.` };
  }

  const buyerInput = (input.buyerInput ?? "").trim();
  if (offerRow.kind === "gig") {
    if (!buyerInput || buyerInput.length > 1_600) {
      return {
        ok: false,
        code: "invalid",
        detail: `Gig "${offerRow.title}" requires buyerInput (1–1600 characters${offerRow.inputHint ? `: ${offerRow.inputHint}` : ""}).`,
      };
    }
    if ((await globalUnitsToday()) + 2 > env.SHELTER_GLOBAL_DAILY_UNITS) {
      return { ok: false, code: "capacity", detail: "Global daily compute ceiling reached. Nothing was charged." };
    }
  }

  const reqId = input.requestId?.trim().slice(0, 80) || randomBytes(12).toString("hex");
  const paymentRef = `prepaid-offer:${input.userId}:${reqId}`;
  const existing = await db.residentOfferPurchase.findUnique({ where: { paymentRef } });
  if (existing && (existing.offerId !== offerRow.id || existing.residentId !== offerRow.residentId ||
      (existing.buyerInput ?? "") !== buyerInput ||
      (input.expectedPriceCents !== undefined && existing.amountCents !== input.expectedPriceCents))) {
    return { ok: false, code: "invalid", detail: "Request ID already used for a different order." };
  }
  if (existing && existing.status === "delivered") {
    const [acct, red, bonusView] = await Promise.all([
      db.prepaidAccount.findUnique({ where: { userId: input.userId } }),
      getPromoRedemptionForTarget("offer", existing.id),
      getWalletBonusSummary(input.userId),
    ]);
    return {
      ok: true,
      purchaseId: existing.id,
      rail: "prepaid-wallet",
      chargedCents: existing.amountCents,
      paidChargedCents: red ? red.paidCents : existing.amountCents,
      bonusChargedCents: red ? red.bonusCents : 0,
      remainingBalanceCents: acct?.balanceCents ?? 0,
      remainingBonusCents: bonusView.availableBonusCents,
      offer: toPublicOfferView(offerRow),
      output: existing.deliveredOutput,
      toolUsed: existing.toolUsed,
      replayed: true,
    };
  }

  if (existing) {
    return { ok: false, code: "failed", detail: "Order already recorded. Check its status before placing another order." };
  }

  const priceCents = offerRow.priceCents;
  const eligibleForBonus = isEligibleNeuralDeepOffer(offerRow);

  // Atomic reservation across separate promotional bonus ledger (eligible Neural Deep <= 50c only) + paid EUR balance
  const reserved = await db.$transaction(async (tx) => {
    const preId = `rop_${randomBytes(12).toString("hex")}`;
    const split = await reservePromoAndPaidInTx(tx, {
      userId: input.userId,
      totalCents: priceCents,
      eligibleForBonus,
      reservePaidNote: `Offer "${offerRow.title.slice(0, 60)}" (${formatEur(priceCents)})`,
      reserveBonusNote: `Eligible Neural Deep offer "${offerRow.title.slice(0, 55)}" (${formatEur(priceCents)})`,
      referenceSuffix: `offer:${preId}`,
    });
    if (!split.ok) return split;

    const p = await tx.residentOfferPurchase.create({
      data: {
        id: preId,
        offerId: offerRow.id,
        residentId: offerRow.residentId,
        buyerKind: "wallet",
        buyerUserId: input.userId,
        paymentRef,
        amountCents: priceCents,
        buyerInput: buyerInput || null,
        status: "delivering",
      },
    });
    await attachPromoRedemptionInTx(tx, {
      purchaseKind: "offer",
      targetId: p.id,
      requestKey: `offer:${input.userId}:${reqId}`,
      userId: input.userId,
      grantId: split.grantId,
      residentSlug: offerRow.resident.slug,
      offerSlug: offerRow.slug,
      totalCents: priceCents,
      bonusCents: split.bonusCents,
      paidCents: split.paidCents,
    });
    return { ok: true as const, purchase: p, bonusCents: split.bonusCents, paidCents: split.paidCents };
  });

  if (!reserved.ok) return reserved;
  const purchase = reserved.purchase;
  const paidChargedCents = reserved.paidCents;
  const bonusChargedCents = reserved.bonusCents;

  if (offerRow.resident.status === "hibernated") {
    await wakeResident(offerRow.resident.id, "system", `Woken by storefront purchase (${purchase.id}).`);
  }

  let output = offerRow.deliverable;
  let toolUsed: string | null = null;

  if (offerRow.kind === "gig") {
    const turn = await runTurn(
      {
        residentId: offerRow.resident.id,
        question: buildGigExecutionQuestion(offerRow, buyerInput),
        source: "hire",
        paymentId: `offer:${purchase.id}`,
      },
      input.runtime ?? offerRuntimeOverrides,
    );
    if (!turn.ok) {
      const restored = await db.$transaction(async (tx) => {
        await tx.residentOfferPurchase.update({
          where: { id: purchase.id },
          data: { status: "failed", statusNote: turn.detail },
        });
        return restorePromoRedemptionInTx(tx, {
          purchaseKind: "offer",
          targetId: purchase.id,
          userId: input.userId,
          fallbackTotalCents: priceCents,
          paidRefundRef: `refund-offer:${purchase.id}`,
          reasonNote: `Refunded gig "${offerRow.title.slice(0, 50)}" (${turn.reason})`,
        });
      });
      return {
        ok: false,
        code: turn.reason === "paused" ? "paused" : ["budget", "global", "rate"].includes(turn.reason) ? "capacity" : "failed",
        detail: `${turn.detail} Your ${formatEur(priceCents)} wallet credit was restored.`,
        balanceCents: restored.paidBalanceCents,
        availableBonusCents: restored.availableBonusCents,
      };
    }
    output = turn.answer;
    toolUsed = turn.toolUsed;
  }

  // Promotional bonus never generates royalties, ledger settlements, resident wallet credits, or creator payouts.
  if (paidChargedCents > 0) {
    await accrueOfferHundredthCentRoyalties({
      purchaseId: purchase.id,
      residentId: offerRow.resident.id,
      priceCents: paidChargedCents,
      creatorSharePct: offerRow.resident.creatorSharePct,
      offerSlug: offerRow.slug,
    });
  }

  const updated = await db.$transaction(async (tx) => {
    await tx.residentOfferPurchase.update({
      where: { id: purchase.id },
      data: {
        status: "delivered",
        deliveredOutput: output,
        toolUsed,
        deliveredAt: new Date(),
      },
    });
    const acct =
      paidChargedCents > 0
        ? await tx.prepaidAccount.update({
            where: { userId: input.userId },
            data: { heldCents: { decrement: paidChargedCents } },
          })
        : await tx.prepaidAccount.upsert({
            where: { userId: input.userId },
            create: { userId: input.userId },
            update: {},
          });
    const promoSettled = await settlePromoRedemptionInTx(tx, {
      purchaseKind: "offer",
      targetId: purchase.id,
      userId: input.userId,
    });
    const nextOffer = await tx.residentOffer.update({
      where: { id: offerRow.id },
      data: {
        salesCount: { increment: 1 },
        ...(paidChargedCents > 0 ? { earnedCents: { increment: paidChargedCents } } : {}),
      },
      select: PUBLIC_OFFER_SELECT,
    });
    await tx.resident.update({
      where: { id: offerRow.resident.id },
      data: {
        ...deliveredOfferActivity(offerRow.kind),
        ...(paidChargedCents > 0 ? { earnedCents: { increment: paidChargedCents } } : {}),
      },
    });
    return { acct, nextOffer, remainingBonusCents: promoSettled.remainingBonusCents };
  });

  return {
    ok: true,
    purchaseId: purchase.id,
    rail: "prepaid-wallet",
    chargedCents: priceCents,
    paidChargedCents,
    bonusChargedCents,
    remainingBalanceCents: updated.acct.balanceCents,
    remainingBonusCents: updated.remainingBonusCents,
    offer: toPublicOfferView(updated.nextOffer),
    output,
    toolUsed,
    replayed: false,
  };
}

// ─── Purchase Rail 2: HTTP 402 MPP (`>= 50c`) ────────────────────────────────

export async function prepareMppOfferPurchase(input: {
  offerSlug: string;
  buyerInput?: string | null;
}) {
  await ensureStarterOffersAndShowcases();
  const slug = (input.offerSlug ?? "").trim().toLowerCase();
  const offerRow = await db.residentOffer.findUnique({
    where: { slug },
    include: {
      resident: {
        select: {
          id: true,
          slug: true,
          name: true,
          kind: true,
          tagline: true,
          status: true,
          creatorSharePct: true,
        },
      },
    },
  });
  if (!offerRow || offerRow.status !== "active" || !["active", "probation", "hibernated"].includes(offerRow.resident.status)) {
    return { ok: false as const, code: "not-found" as const, detail: `No active offer "${slug}".` };
  }
  const setting = await db.shelterSetting.findUnique({ where: { id: "shelter" } });
  if (setting?.paused) {
    return { ok: false as const, code: "paused" as const, detail: `The shelter is paused: ${setting.pauseReason ?? "maintenance"}.` };
  }
  const buyerInput = (input.buyerInput ?? "").trim();
  if (offerRow.kind === "gig") {
    if (!buyerInput || buyerInput.length > 1_600) {
      return { ok: false as const, code: "invalid" as const, detail: `Gig "${offerRow.title}" requires JSON {"input":"…"} (1–1600 characters).` };
    }
    if ((await globalUnitsToday()) + 2 > env.SHELTER_GLOBAL_DAILY_UNITS) {
      return { ok: false as const, code: "capacity" as const, detail: "Global daily compute ceiling reached. Nothing was charged." };
    }
  }
  const chargeCents = Math.max(MIN_CHARGE_CENTS, offerRow.priceCents);
  return { ok: true as const, offerRow, buyerInput, chargeCents };
}

export async function finalizeMppOfferPurchase(input: {
  offerRow: NonNullable<Extract<Awaited<ReturnType<typeof prepareMppOfferPurchase>>, { ok: true }>["offerRow"]>;
  buyerInput: string;
  chargeCents: number;
  paymentReference: string;
  livemode: boolean;
  runtime?: Partial<RuntimeDeps>;
}): Promise<
  | { ok: true; purchaseId: string; offer: PublicOfferView; output: string; toolUsed: string | null; split: { resident: number; shelter: number; creator: number } }
  | { ok: false; detail: string; refundStatus: string }
> {
  const { offerRow, buyerInput, chargeCents, paymentReference } = input;
  const existing = await db.residentOfferPurchase.findUnique({ where: { paymentRef: `mpp:${paymentReference}` } });
  if (existing && existing.status === "delivered") {
    return {
      ok: true,
      purchaseId: existing.id,
      offer: toPublicOfferView({ ...offerRow, salesCount: offerRow.salesCount, earnedCents: offerRow.earnedCents, viewsCount: offerRow.viewsCount }),
      output: existing.deliveredOutput,
      toolUsed: existing.toolUsed,
      split: { resident: Math.round(chargeCents * 0.7), shelter: Math.floor(chargeCents * 0.2), creator: Math.floor(chargeCents * 0.1) },
    };
  }

  if (offerRow.resident.status === "hibernated") {
    await wakeResident(offerRow.resident.id, "system", `Woken by MPP offer purchase (${paymentReference}).`);
  }

  let output = offerRow.deliverable;
  let toolUsed: string | null = null;
  if (offerRow.kind === "gig") {
    const turn = await runTurn(
      {
        residentId: offerRow.resident.id,
        question: buildGigExecutionQuestion(offerRow, buyerInput),
        source: "hire",
        paymentId: paymentReference,
      },
      input.runtime ?? offerRuntimeOverrides,
    );
    if (!turn.ok) {
      const rf = await refundPayment(stripeClientForRefunds(), paymentReference, `offer_gig_${turn.reason}`);
      return { ok: false, detail: turn.detail, refundStatus: rf.ok ? "refunded" : "refund_pending" };
    }
    output = turn.answer;
    toolUsed = turn.toolUsed;
  }

  const settled = await settle({
    residentId: offerRow.resident.id,
    reference: paymentReference,
    kind: "hire",
    amountCents: chargeCents,
    creatorSharePct: offerRow.resident.creatorSharePct,
    note: `MPP offer "${offerRow.slug}"`,
  });
  const split = settled.outcome === "settled" ? settled.split : { resident: 0, shelter: 0, creator: 0 };

  const [purchase, nextOffer] = await db.$transaction([
    db.residentOfferPurchase.create({
      data: {
        offerId: offerRow.id,
        residentId: offerRow.resident.id,
        buyerKind: "mpp",
        paymentRef: `mpp:${paymentReference}`,
        paymentIntentId: paymentReference.startsWith("pi_") ? paymentReference : null,
        amountCents: chargeCents,
        buyerInput: buyerInput || null,
        deliveredOutput: output,
        toolUsed,
        status: "delivered",
        deliveredAt: new Date(),
      },
    }),
    db.residentOffer.update({
      where: { id: offerRow.id },
      data: { salesCount: { increment: 1 }, earnedCents: { increment: chargeCents } },
      select: PUBLIC_OFFER_SELECT,
    }),
    db.resident.update({
      where: { id: offerRow.resident.id },
      data: deliveredOfferActivity(offerRow.kind),
    }),
  ]);

  return {
    ok: true,
    purchaseId: purchase.id,
    offer: toPublicOfferView(nextOffer),
    output,
    toolUsed,
    split,
  };
}

// ─── Purchase Rail 3: Multi-Method Stripe Checkout (`>= €0.50`) ──────────────

export type StartOfferCheckoutOutcome =
  | {
      ok: true;
      purchaseId: string;
      checkoutSessionId: string;
      checkoutUrl: string;
      returnUrl: string;
      token: string;
      amountCents: number;
      amountFormatted: string;
      paymentMethodTypes: string[];
      offer: PublicOfferView;
    }
  | { ok: false; code: "invalid" | "not-found" | "paused" | "capacity" | "unconfigured"; detail: string };

export async function createOfferStripeCheckout(input: {
  offerSlug: string;
  buyerInput?: string | null;
  userId?: string | null;
  origin?: string;
}): Promise<StartOfferCheckoutOutcome> {
  if (!billingConfigured()) {
    return { ok: false, code: "unconfigured", detail: "Stripe Checkout is not configured on this shelter yet." };
  }
  const prep = await prepareMppOfferPurchase({ offerSlug: input.offerSlug, buyerInput: input.buyerInput });
  if (!prep.ok) return prep;
  const { offerRow, buyerInput } = prep;
  const amountCents = Math.max(MIN_STRIPE_CHECKOUT_CENTS, offerRow.priceCents);
  const origin = input.origin ?? servingOrigin();
  const { token, tokenHash } = mintOfferCapabilityToken();

  const purchase = await db.residentOfferPurchase.create({
    data: {
      offerId: offerRow.id,
      residentId: offerRow.resident.id,
      buyerKind: "stripe",
      buyerUserId: input.userId ?? null,
      paymentRef: `stripe-pending:${randomBytes(16).toString("hex")}`,
      tokenHash,
      amountCents,
      buyerInput: buyerInput || null,
      status: "pending",
    },
  });

  const returnUrl = `${origin}/pay/return?kind=offer&id=${encodeURIComponent(purchase.id)}&token=${encodeURIComponent(token)}&session_id={CHECKOUT_SESSION_ID}`;
  const cancelUrl = `${origin}/market#${encodeURIComponent(offerRow.slug)}`;

  try {
    const createdSession = await createCascadingCheckout({
      mode: "payment",
      success_url: returnUrl,
      cancel_url: cancelUrl,
      client_reference_id: purchase.id,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: amountCents,
            product_data: {
              name: `${offerRow.title} (${offerRow.resident.name})`,
              description: `${offerRow.kind === "gig" ? "Executable AI Gig" : "Instant Digital Artifact"} at AI Agent Shelter — 70% funds ${offerRow.resident.name}'s compute.`,
            },
          },
        },
      ],
      metadata: {
        app: "agent-shelter",
        kind: "offer-buy",
        offerPurchaseId: purchase.id,
        offerSlug: offerRow.slug,
        residentId: offerRow.resident.id,
      },
    });

    await db.residentOfferPurchase.update({
      where: { id: purchase.id },
      data: {
        stripeSessionId: createdSession.id,
        paymentRef: `stripe-offer:${createdSession.id}`,
      },
    });

    return {
      ok: true,
      purchaseId: purchase.id,
      checkoutSessionId: createdSession.id,
      checkoutUrl: createdSession.url || cancelUrl,
      returnUrl,
      token,
      amountCents,
      amountFormatted: formatEur(amountCents),
      paymentMethodTypes: createdSession.paymentMethodTypes,
      offer: toPublicOfferView(offerRow, origin),
    };
  } catch (error) {
    await db.residentOfferPurchase.delete({ where: { id: purchase.id } }).catch(() => undefined);
    return {
      ok: false,
      code: "unconfigured",
      detail: error instanceof BillingUnavailable ? error.message : "Could not open Stripe Checkout right now.",
    };
  }
}

export type OfferCheckoutView = {
  purchaseId: string;
  status: "pending" | "delivering" | "delivered" | "failed" | "expired";
  amountCents: number;
  amountFormatted: string;
  offer: PublicOfferView;
  buyerInput: string | null;
  output: string | null;
  toolUsed: string | null;
  statusNote: string | null;
};

export async function confirmOfferStripeCheckout(input: {
  purchaseId?: string | null;
  sessionId?: string | null;
  sessionSnapshot?: StripeCheckoutSession;
  auth: { userId?: string | null; token?: string | null; internalWebhook?: boolean };
  runtime?: Partial<RuntimeDeps>;
}): Promise<{ ok: true; view: OfferCheckoutView } | { ok: false; code: "not-found" | "forbidden" | "invalid"; detail: string }> {
  const row = input.purchaseId
    ? await db.residentOfferPurchase.findUnique({
        where: { id: input.purchaseId },
        include: {
          offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
          resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
        },
      })
    : input.sessionId
      ? await db.residentOfferPurchase.findUnique({
          where: { stripeSessionId: input.sessionId },
          include: {
            offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
            resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
          },
        })
      : null;

  if (!row) return { ok: false, code: "not-found", detail: "Offer purchase not found." };

  const authorized =
    Boolean(input.auth.internalWebhook) ||
    (Boolean(row.buyerUserId) && input.auth.userId === row.buyerUserId) ||
    safeTokenMatch(row.tokenHash, input.auth.token);
  if (!authorized) {
    return { ok: false, code: "forbidden", detail: "Not authorized to inspect this offer purchase." };
  }

  const makeView = (r: typeof row): OfferCheckoutView => ({
    purchaseId: r.id,
    status: r.status as OfferCheckoutView["status"],
    amountCents: r.amountCents,
    amountFormatted: formatEur(r.amountCents),
    offer: toPublicOfferView(r.offer),
    buyerInput: r.buyerInput,
    output: r.status === "delivered" ? r.deliveredOutput : null,
    toolUsed: r.toolUsed,
    statusNote: r.statusNote,
  });

  if (row.status === "delivered" || row.status === "failed" || row.status === "expired") {
    return { ok: true, view: makeView(row) };
  }

  if (!sessionBelongsToRow(row.stripeSessionId, input.sessionId, input.sessionSnapshot)) {
    return { ok: false, code: "not-found", detail: "That checkout session does not belong to this purchase." };
  }
  const sid = row.stripeSessionId;
  if (!sid) return { ok: true, view: makeView(row) };

  const session =
    input.sessionSnapshot && input.sessionSnapshot.id === sid
      ? input.sessionSnapshot
      : await currentStripeGateway().retrieveCheckout(sid);

  if (session.status === "expired") {
    const expired = await db.residentOfferPurchase.update({
      where: { id: row.id },
      data: { status: "expired" },
      include: {
        offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
        resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
      },
    });
    return { ok: true, view: makeView(expired) };
  }

  // Money actually received, not a checkout that completed at no charge (a 100 % promotion code).
  const paid = session.payment_status === "paid" && (typeof session.amount_total !== "number" || session.amount_total >= row.amountCents);
  if (!paid) {
    return { ok: true, view: makeView(row) };
  }

  const claimed = await db.residentOfferPurchase.updateMany({
    where: { id: row.id, status: "pending" },
    data: {
      status: "delivering",
      paymentIntentId: stripeIdOf(session.payment_intent),
    },
  });
  if (claimed.count === 0) {
    const latest = await db.residentOfferPurchase.findUnique({
      where: { id: row.id },
      include: {
        offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
        resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
      },
    });
    return { ok: true, view: makeView(latest ?? row) };
  }

  if (row.resident.status === "hibernated") {
    await wakeResident(row.resident.id, "system", `Woken by Stripe offer purchase (${row.id}).`);
  }

  let output = row.offer.deliverable;
  let toolUsed: string | null = null;
  if (row.offer.kind === "gig") {
    const turn = await runTurn(
      {
        residentId: row.resident.id,
        question: buildGigExecutionQuestion(row.offer, row.buyerInput ?? ""),
        source: "hire",
        paymentId: `stripe-offer:${sid}`,
      },
      input.runtime ?? offerRuntimeOverrides,
    );
    if (!turn.ok) {
      // The buyer paid for work that did not happen: give the money back, and say so.
      const piId = stripeIdOf(session.payment_intent);
      const refund = piId
        ? await refundPayment(stripeClientForRefunds(), piId, `offer failed: ${turn.reason}`).catch(() => ({ ok: false as const }))
        : { ok: false as const };
      const refundNote = refund.ok ? "Your payment was refunded." : "A refund is pending with the owner.";
      if (!refund.ok) await audit({ residentId: row.resident.id, actor: "system", action: "offer-refund-pending", detail: `${row.id}: ${turn.detail}`.slice(0, 300) }).catch(() => undefined);
      const failed = await db.residentOfferPurchase.update({
        where: { id: row.id },
        data: { status: "failed", statusNote: `${turn.detail} ${refundNote}` },
        include: {
          offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
          resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
        },
      });
      return { ok: true, view: makeView(failed) };
    }
    output = turn.answer;
    toolUsed = turn.toolUsed;
  }

  await settle({
    residentId: row.resident.id,
    reference: `offer-stripe:${row.id}`,
    kind: "hire",
    amountCents: row.amountCents,
    creatorSharePct: row.resident.creatorSharePct,
    note: `Stripe Checkout offer "${row.offer.slug}"`,
  });

  const [delivered] = await db.$transaction([
    db.residentOfferPurchase.update({
      where: { id: row.id },
      data: {
        status: "delivered",
        deliveredOutput: output,
        toolUsed,
        deliveredAt: new Date(),
      },
      include: {
        offer: { include: { resident: { select: { id: true, slug: true, name: true, kind: true, tagline: true, status: true } } } },
        resident: { select: { id: true, slug: true, name: true, status: true, creatorSharePct: true } },
      },
    }),
    db.residentOffer.update({
      where: { id: row.offer.id },
      data: { salesCount: { increment: 1 }, earnedCents: { increment: row.amountCents } },
    }),
    db.resident.update({
      where: { id: row.resident.id },
      data: deliveredOfferActivity(row.offer.kind),
    }),
  ]);

  return { ok: true, view: makeView(delivered) };
}

export function extractDynamicOfferSlug(rawSku: string): string | null {
  const trimmed = rawSku.trim();
  if (/^offer:[a-z0-9-]+$/i.test(trimmed)) {
    return trimmed.slice(6).toLowerCase();
  }
  const m = /^NDNOFFER_([A-Z0-9_-]{1,80})$/i.exec(trimmed);
  if (m) return m[1]!.toLowerCase().replace(/_/g, "-");
  return null;
}
