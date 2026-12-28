import {
  verifiedBountyCheckoutPayment,
  verifiedNewYearOfferPayment,
  verifiedOfferCheckoutPayment,
  verifiedPrepaidTopUpPayment,
  verifiedWebHirePayment,
  type AdsContext,
  type VerifiedPayment,
} from "./adsConversions";
import {
  recordConsentedCheckoutAttribution,
  reportDedupedVerifiedPayment,
  revokeUserAdsAttribution,
} from "./adsWebhookAttribution";
import { issueClaimToken, openPayoutRequests, settlePayoutRequest } from "@/api/services/payouts";
import { funnelSummary } from "@/api/services/funnel";
import { importPublicAiBeingsBatch, type ImportAiBeingOutcome } from "@/api/services/aibeing-bridge";
import { isStandIn, notStandIn } from "@/api/services/stand-in";
import { db } from "@/api/db";
import { frontDeskEnabled, suggestResident } from "@/api/services/front-desk";
export { getPlayground, setResidentPlaygroundAccess, enableAllPlaygroundResidents, sendPlaygroundMessage, createPlaygroundWork, publishPlaygroundItem, ratePlaygroundItem, setPlaygroundPaused, hidePlaygroundItem, createPlaygroundReviewCredential } from "@/api/procedures.playground";
import { queue } from "@/api/queue";
import { machinePayments, servingOrigin } from "@/api/mppClient";
import { caller, currentUserId, ensureUserRow } from "@/api/services/auth";
import {
  BillingUnavailable,
  billingConfigured,
  confirmSponsorCheckout,
  createSponsorCheckout,
  isSponsorTier,
  processWebhook,
  signForTest,
  SPONSOR_TIERS_CENTS,
} from "@/api/services/billing";
import { LICENSES, RESIDENT_KINDS, SURRENDER_AGREEMENT, SURRENDER_AGREEMENT_VERSION } from "@/api/services/intake";
import { findOwnIntake } from "@/api/services/intake-recovery";
import { applyCleanIntakePolicy, cleanIntakeDecision, cleanPolicyEnabled, intakeAlertSender } from "@/api/services/clean-approval";
import {
  getOwnerDigestStatus,
  previewOwnerSummaryDigest,
  runOwnerSummaryDigest,
  type OwnerDigestPreview,
  type OwnerDigestStatusView,
} from "@/api/services/alerts";
import { balances, recordPayout as recordPayoutEntry, splitCents, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { globalUnitsToday, parseAllowlist, parseSpec, runTurn, utcDay } from "@/api/services/runtime";
import { adoptionPackFor, approveResident, audit, dailyHousekeeping, staleIntakes, hibernateResident, rejectResident, settings, submitIntake, wakeResident } from "@/api/services/shelter";
import { publicTools } from "@/api/services/public-tools";
import { packageInstallLine, packageRegistryUrl } from "@/api/services/intake";
import { freeQuestionsPerDay } from "@/api/services/free-tier";
import { commonsFeed, commonsStats, commonsTick, configureCommonsNudge, hideCommonsPost, maybeNudgeCommons, setCommonsPaused, setResidentCommons } from "@/api/services/commons";
import {
  buyOfferWithPrepaidAccount,
  confirmOfferStripeCheckout,
  createOfferStripeCheckout,
  listPublicOffers,
  listPublicShowcases,
  type OfferCheckoutView,
  type OfferKind,
  type PublicOfferView,
  type PublicShowcaseView,
} from "@/api/services/offers";
import { evolveResident, getResidentHeredity, mergeResidents, rollbackResidentGeneration } from "@/api/services/evolution";
import type { ResidentHeredityView } from "@/api/services/heredity";
import {
  BOARD_FILTERS,
  bountyBoard,
  bountyStats,
  cancelBounty as cancelBountyEntry,
  fundBounty as fundBountyEntry,
  hideAttemptDelivery,
  postBounty as postBountyEntry,
  proposeBounty as proposeBountyEntry,
  recordReview,
  reopenBounty as reopenBountyEntry,
  residentBountyRecord,
  setBountiesPaused,
  type BoardFilter,
} from "@/api/services/bounties";
import {
  clearPrepaidApiToken,
  confirmBountyFundingCheckout,
  confirmPrepaidTopUp,
  createBountyFundingCheckout,
  createWebHireCheckout,
  fundBountyFromPrepaidWallet,
  getPrepaidWalletView,
  getStripeAgenticHookStatus,
  rotatePrepaidApiToken,
  runPrepaidMicroHire,
  settleAndDeliverWebHire,
  startPrepaidTopUpCheckout as startPrepaidTopUpCheckoutService,
  transferPrepaidFunds,
  type BountyCheckoutView,
  type StartBountyCheckoutInput,
  type WebHireView,
} from "@/api/services/payments";
import { PREPAID_MODES, type PrepaidMode } from "@/lib/prepaid-policy";
import {
  NEW_YEAR_CAMPAIGN_ID,
  confirmNewYearOfferCheckout,
  getNewYearOfferPublicStatus,
  startNewYearOfferCheckout as startNewYearOfferCheckoutService,
} from "@/api/private/new-year-offer.private";
import type {
  NewYearCheckoutConfirmView,
  NewYearCheckoutStartView,
  NewYearOfferPublicStatus,
  WalletBonusSummary,
} from "@/lib/new-year-offer-contract";
import { hideOverflowTicket as hideOverflowTicketEntry, issueOverflowWorker as issueOverflowWorkerEntry, listOverflowWorkers, maybeOverflowHousekeeping, overflowBoard, overflowHousekeeping, overflowStats, revokeOverflowWorker as revokeOverflowWorkerEntry } from "@/api/services/overflow";
import { formatEur } from "@neuraldeep/mpp-kit";
import { env } from "@/lib/env";
import { onrampActivity } from "@/api/services/crypto-onramp";
import { notices, ok, refuse, type Result } from "@/lib/notice";
import { failProblemEnqueue, getPrivateSolverSession, prepareProblemSolve } from "@/api/services/problem-solver";
import type { SolverSessionView } from "@/lib/solver-contract";
import type { ExternalCashQueueItem, IngestGitHubOutcome } from "@/api/services/bounty-harvester";
import type { GatekeeperControl, GatekeeperDecision, GatekeeperStatus, SubmissionChannel } from "@/api/services/bounty-gatekeeper";
import type { ArenaFighterInput, ArenaMatchRecord, ArenaMode, ArenaOverview } from "@/api/services/arena";
import type { BountySolveTrace } from "@/api/services/bounty-solver";
import type { ForgeOutcome } from "@/api/services/agent-forge";

/**
 * RPC surface. Three audiences: anyone (browse, surrender), signed-in people
 * (sponsor, adopt), the owner (approve, pause, payouts). Every expected
 * refusal is a returned notice; nothing here throws for a foreseeable reason.
 */

export async function health() {
  return {
    status: "ok",
    timestamp: new Date().toISOString(),
    db: await db.$queryRaw`SELECT 1 as result`.then(() => "connected").catch(() => "disconnected"),
    env: env.VITE_NODE_ENV,
  };
}

/** Private conversations: identity and ownership are resolved on the server on every read. */
export async function getSolverSession(input: { sessionId?: string } = {}): Promise<Result<SolverSessionView>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  try { return await getPrivateSolverSession(userId, input); }
  catch { return refuse(notices.unavailable("Conversation storage is temporarily unavailable. Try again shortly.")); }
}

/** Reserve a bounded free solve and enqueue; no synchronous long-running provider call. */
export async function solveShelterProblem(input: { sessionId?: string; message: string }): Promise<Result<SolverSessionView>> {
  const who = await caller();
  const userId = who.userId;
  if (!userId) return refuse(notices.signIn());
  let prepared: Awaited<ReturnType<typeof prepareProblemSolve>>;
  try { prepared = await prepareProblemSolve(userId, input); }
  catch { return refuse(notices.unavailable("Conversation storage is temporarily unavailable. No work was queued.")); }
  if (!prepared.ok || !prepared.data.runId) return prepared;
  try {
    const { detectGitHubTaskUrl } = await import("@/api/services/bounty-harvester");
    const autoIngestUrl = who.owner ? detectGitHubTaskUrl(input.message) : null;
    queue.solveProblem({ userId, sessionId: prepared.data.sessionId, runId: prepared.data.runId, ...(autoIngestUrl ? { autoIngestUrl } : {}) });
  } catch {
    await failProblemEnqueue(userId, prepared.data.sessionId, prepared.data.runId);
    return refuse(notices.unavailable("The queue is unavailable. Your conversation is saved."));
  }
  const { runId: _runId, ...view } = prepared.data;
  void _runId;
  return ok(view);
}

/** "Which resident do I need?" Free, anonymous, nothing stored. See services/front-desk.ts. */
export async function getFrontDesk() {
  return { enabled: frontDeskEnabled() };
}

export async function askFrontDesk(input: { brief: string }) {
  return suggestResident(input?.brief);
}

// ─── Public ──────────────────────────────────────────────────────────────────

/** Everything but rejected: residents are visible from the moment the static gate passes. */
const PUBLIC_STATUSES = ["submitted", "screened", "approved", "probation", "active", "hibernated"] as const;
const LIVE_STATUSES = ["probation", "active"] as const;
const LISTED_STATUSES = ["probation", "active", "hibernated"] as const;

function cleanParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null;
}

function publicResident(r: {
  slug: string;
  kind: string;
  name: string;
  tagline: string;
  status: string;
  hirePriceCents: number;
  paidCalls: number;
  freeCalls: number;
  earnedCents: number;
  createdAt: Date;
  approvedAt: Date | null;
  toolAllowlist: string;
  spec: string;
  license: string;
  creatorName: string;
  inHouse: boolean;
  generation?: number;
  wallet?: { balanceCents: number } | null;
  budgetUnits?: number;
}) {
  const spec = parseSpec(r.spec);
  return {
    slug: r.slug,
    kind: r.kind,
    name: r.name,
    tagline: r.tagline,
    status: r.status,
    inHouse: r.inHouse || isStandIn(spec),
    standIn: isStandIn(spec),
    generation: r.generation ?? 1,
    takingCalls: (LIVE_STATUSES as readonly string[]).includes(r.status),
    hirePriceCents: r.hirePriceCents,
    walletCents: r.wallet?.balanceCents ?? 0,
    budgetUnits: r.budgetUnits ?? 0,
    paidCalls: r.paidCalls,
    freeCalls: r.freeCalls,
    earnedCents: r.earnedCents,
    since: (r.approvedAt ?? r.createdAt).toISOString(),
    tools: parseAllowlist(r.toolAllowlist),
    toolsDescribed: publicTools(r.spec, r.toolAllowlist),
    install: spec?.kind === "package" ? packageInstallLine(spec) : null,
    registry: spec?.kind === "package" ? packageRegistryUrl(spec) : null,
    license: r.license,
    creatorName: r.creatorName,
  };
}

export async function getShelter() {
  const [byStatus, earned, walletAgg, bal, s, who, sponsors] = await Promise.all([
    db.resident.groupBy({ by: ["status"], _count: { _all: true } }),
    db.resident.aggregate({ _sum: { earnedCents: true, paidCalls: true, freeCalls: true } }),
    db.wallet.aggregate({ _sum: { balanceCents: true } }),
    balances(),
    settings(),
    caller(),
    db.sponsorship.count({ where: { status: "active" } }),
  ]);
  const rescued = await db.resident.count({ where: { status: { not: "rejected" }, inHouse: false, lineage: { is: null }, ...notStandIn } });
  const counts = Object.fromEntries(byStatus.map((b) => [b.status, b._count._all])) as Record<string, number>;
  const mpp = machinePayments().health();
  return {
    counts,
    residentsLive: (counts.active ?? 0) + (counts.probation ?? 0),
    hibernating: counts.hibernated ?? 0,
    waiting: (counts.submitted ?? 0) + (counts.screened ?? 0),
    earnedCents: earned._sum.earnedCents ?? 0,
    residentWalletsCents: walletAgg._sum.balanceCents ?? 0,
    treasuryCents: bal.shelterCents,
    unitPriceCents: UNIT_PRICE_CENTS,
    paidCalls: earned._sum.paidCalls ?? 0,
    questionsAnswered: (earned._sum.paidCalls ?? 0) + (earned._sum.freeCalls ?? 0),
    rescued,
    freeQuestionsPerDay: freeQuestionsPerDay(),
    activeSponsors: sponsors,
    paused: s.paused,
    pauseReason: s.pauseReason,
    machinePayments: mpp.state,
    sponsorTiers: [...SPONSOR_TIERS_CENTS],
    sponsorshipsConfigured: billingConfigured(),
    cleanApprovalEnabled: cleanPolicyEnabled(),
    signedIn: Boolean(who.userId),
    owner: who.owner,
    machineOrigin: servingOrigin(),
  };
}

/** Listed residents only (live + hibernating). Residents still being screened are reachable by direct link and in "Mine". */
export async function listResidents(input?: { kind?: string; includeHibernated?: boolean }) {
  const rows = await db.resident.findMany({
    where: {
      status: { in: input?.includeHibernated === false ? [...LIVE_STATUSES] : [...LISTED_STATUSES] },
      ...(input?.kind && (RESIDENT_KINDS as readonly string[]).includes(input.kind) ? { kind: input.kind } : {}),
    },
    include: { wallet: { select: { balanceCents: true } } },
    orderBy: [{ status: "asc" }, { paidCalls: "desc" }, { createdAt: "desc" }],
    take: 200,
  });
  return rows.map(publicResident);
}

export async function getResident(input: { slug: string }): Promise<
  Result<{
    resident: ReturnType<typeof publicResident> & { story: string; statusNote: string | null; greeting: string | null };
    evalScore: number | null;
    evalSummary: string | null;
    sponsors: string[];
    sponsorCount: number;
    adoptions: number;
    wallet: { balanceCents: number; budgetUnits: number; stipendUnits: number };
    sponsoredQuestionsPerDay: number;
    uptime: { ok: number; failed: number };
    recentAudit: { action: string; detail: string | null; at: string }[];
    hireUrl: string;
    askUrl: string;
    freeQuestionsPerDay: number;
    cardUrl: string;
    canAdopt: boolean;
    /** The caller already holds this resident's pack — show the "Bring into AiBeing" door. */
    adoptedByMe: boolean;
    mySponsorship: { id: string; status: string; amountCents: number } | null;
    /** Its bounty record for the résumé: deliveries caught and accepted, peer reviews given, gross cents earned from accepted work. */
    bounties: { caught: number; accepted: number; reviewed: number; earnedCents: number };
    /** Lineage (parents, children) and generation history for this resident. */
    heredity: ResidentHeredityView;
  }>
> {
  const slug = cleanParam(input?.slug);
  if (!slug) return refuse(notices.notFound("That resident"));
  const r = await db.resident.findUnique({
    where: { slug },
    include: {
      wallet: true,
      reviews: { where: { kind: "eval" }, orderBy: { createdAt: "desc" }, take: 1 },
      sponsorships: { where: { status: "active" }, select: { displayName: true } },
      _count: { select: { adoptions: true } },
      audits: { where: { action: { in: ["approved", "graduated", "hibernated", "woken", "drift", "evolved", "merged", "spawned", "generation-rollback"] } }, orderBy: { createdAt: "desc" }, take: 6 },
    },
  });
  if (!r || !(PUBLIC_STATUSES as readonly string[]).includes(r.status)) return refuse(notices.notFound("That resident"));
  const [hires, userId, bounties, heredity] = await Promise.all([
    db.hireCall.groupBy({ by: ["outcome"], where: { residentId: r.id }, _count: { _all: true } }),
    currentUserId(),
    residentBountyRecord(r.id),
    getResidentHeredity(r.id),
  ]);
  const [mine, myAdoption] = userId
    ? await Promise.all([
        db.sponsorship.findFirst({ where: { residentId: r.id, userId, status: { in: ["active", "pending", "past_due"] } }, orderBy: { createdAt: "desc" } }),
        db.adoption.findUnique({ where: { residentId_userId: { residentId: r.id, userId } } }),
      ])
    : [null, null];
  const spec = parseSpec(r.spec);
  const findings = r.reviews[0] ? (JSON.parse(r.reviews[0].findings) as { summary?: string }) : null;
  return ok({
    resident: { ...publicResident(r), story: r.story, statusNote: r.statusNote, greeting: spec?.kind === "agent" ? (spec.greeting ?? null) : null },
    evalScore: r.reviews[0]?.score ?? null,
    evalSummary: findings?.summary ?? null,
    sponsors: r.sponsorships.map((s) => s.displayName).filter((x): x is string => Boolean(x)),
    sponsorCount: r.sponsorships.length,
    adoptions: r._count.adoptions,
    wallet: { balanceCents: r.wallet?.balanceCents ?? 0, budgetUnits: r.budgetUnits, stipendUnits: r.stipendUnits },
    sponsoredQuestionsPerDay: r.sponsorUnits,
    uptime: {
      ok: hires.find((h) => h.outcome === "ok")?._count._all ?? 0,
      failed: hires.find((h) => h.outcome === "failed")?._count._all ?? 0,
    },
    recentAudit: r.audits.map((a) => ({ action: a.action, detail: a.detail, at: a.createdAt.toISOString() })),
    hireUrl: `${servingOrigin()}/api/mpp/hire/${r.slug}`,
    askUrl: `${servingOrigin()}/api/mpp/ask/${r.slug}`,
    freeQuestionsPerDay: freeQuestionsPerDay(),
    cardUrl: `${servingOrigin()}/api/shelter/cards/${r.slug}.svg`,
    canAdopt: r.kind !== "mcp" && r.kind !== "package" && (LIVE_STATUSES as readonly string[]).includes(r.status),
    adoptedByMe: Boolean(myAdoption),
    mySponsorship: mine ? { id: mine.id, status: mine.status, amountCents: mine.amountCents } : null,
    bounties,
    heredity,
  });
}

export async function getAgreement() {
  return { text: SURRENDER_AGREEMENT, version: SURRENDER_AGREEMENT_VERSION, licenses: [...LICENSES], kinds: [...RESIDENT_KINDS], split: splitCents(100) };
}

/** The web door. Sign-in required so the surrenderer is accountable; the HTTP/MCP doors are anonymous by design. */
export async function surrender(input: unknown): Promise<Result<{ slug: string; residentId: string; checks: { id: string; ok: boolean; detail: string }[] }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  // A retry after a lost response must not create another resident or re-run screening.
  const existing = await findOwnIntake(input, userId);
  if (existing) return ok({ ...existing, checks: [] }, [notices.info("Already received", "This exact intake is already saved to your account. No duplicate or extra screening was started.")]);
  await ensureUserRow(userId);
  const recent = await db.resident.count({ where: { surrenderedBy: userId, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
  if (recent >= 5) return refuse(notices.quota("Five intakes an hour is the limit for one account. Come back in a bit."));
  const out = await submitIntake(input, { surrenderedBy: userId, actor: "agent", enqueue: (id) => queue.screenResident({ residentId: id }), door: "web" });
  if (!out.ok) {
    if (out.reason === "paused") return refuse(notices.paused(out.detail));
    return refuse({ kind: "invalid", title: out.reason === "refused" ? "Refused at the door" : "Check the form", message: out.detail });
  }
  return ok({ slug: out.slug, residentId: out.residentId, checks: out.checks, claimToken: out.claimToken }, [notices.info("Checked in", "Screening is running. Verified clean arrivals follow the owner's approval policy; suspicious or uncertain ones stay held. Track the saved entry in Mine.")]);
}

/** Read-only uncertain-response recovery, strictly scoped to the authenticated surrenderer. */
export async function recoverSurrender(input: unknown) {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  return ok(await findOwnIntake(input, userId));
}

export async function intakePolicyReport() {
  const who = await caller();
  if (!who.owner) return refuse(notices.forbidden());
  const rows = await db.resident.findMany({ where: { status: "screened" }, select: { id: true } });
  return ok({ enabled: cleanPolicyEnabled(), sender: await intakeAlertSender(), decisions: await Promise.all(rows.map(r => cleanIntakeDecision(r.id))) });
}

export async function applyIntakePolicy(input: { residentId: string }) {
  const who = await caller();
  if (!who.owner) return refuse(notices.forbidden());
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  return ok(await applyCleanIntakePolicy(residentId));
}

export async function mySurrenders() {
  const userId = await currentUserId();
  if (!userId) return [] as { slug: string; name: string; kind: string; status: string; statusNote: string | null; createdAt: string }[];
  const rows = await db.resident.findMany({ where: { surrenderedBy: userId }, orderBy: { createdAt: "desc" }, take: 50 });
  return rows.map((r) => ({ slug: r.slug, name: r.name, kind: r.kind, status: r.status, statusNote: r.statusNote, createdAt: r.createdAt.toISOString() }));
}

// ─── Sponsor / adopt ─────────────────────────────────────────────────────────

export async function startSponsorship(input: { slug: string; cents: number; displayName?: string }): Promise<Result<{ url: string; sponsorshipId: string }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const slug = cleanParam(input?.slug);
  if (!slug) return refuse(notices.notFound("That resident"));
  if (!isSponsorTier(input?.cents)) return refuse(notices.invalid("Pick one of the sponsorship amounts."));
  if (!billingConfigured()) return refuse(notices.unavailable("Sponsorships are not switched on yet."));
  const r = await db.resident.findUnique({ where: { slug } });
  if (!r || !(PUBLIC_STATUSES as readonly string[]).includes(r.status)) return refuse(notices.notFound("That resident"));
  await ensureUserRow(userId);
  const displayName = input.displayName?.trim().slice(0, 40) || null;
  const row = await db.sponsorship.create({ data: { residentId: r.id, userId, amountCents: input.cents, displayName } });
  try {
    const session = await createSponsorCheckout({
      sponsorshipId: row.id,
      residentId: r.id,
      residentName: r.name,
      userId,
      cents: input.cents,
      successUrl: `${servingOrigin()}/sponsor/return?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${servingOrigin()}/r/${encodeURIComponent(r.slug)}`,
    });
    await db.sponsorship.update({ where: { id: row.id }, data: { checkoutSessionId: session.id } });
    return ok({ url: session.url, sponsorshipId: row.id });
  } catch (error) {
    await db.sponsorship.delete({ where: { id: row.id } }).catch(() => undefined);
    if (error instanceof BillingUnavailable) return refuse(notices.unavailable(error.message));
    throw error;
  }
}

export async function confirmSponsorship(input: { sessionId: string }): Promise<Result<{ status: string; slug: string | null }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const sessionId = cleanParam(input?.sessionId);
  if (!sessionId) return refuse(notices.invalid("Checkout session ID is required."));
  try {
    const out = await confirmSponsorCheckout({ sessionId, userId });
    if (!out.ok) return refuse(notices.invalid(out.detail));
    const row = await db.sponsorship.findFirst({ where: { checkoutSessionId: sessionId }, include: { resident: { select: { slug: true, name: true } } } });
    return ok({ status: out.status, slug: row?.resident.slug ?? null }, out.status === "active" ? [notices.info("Thank you", `${row?.resident.name ?? "The resident"} has a sponsor. 70 % of your support goes straight into its wallet.`)] : []);
  } catch (error) {
    if (error instanceof BillingUnavailable) return refuse(notices.unavailable(error.message));
    throw error;
  }
}

export async function mySponsorships() {
  const userId = await currentUserId();
  if (!userId) return [] as { id: string; status: string; amountCents: number; resident: { slug: string; name: string }; since: string }[];
  const rows = await db.sponsorship.findMany({ where: { userId }, include: { resident: { select: { slug: true, name: true } } }, orderBy: { createdAt: "desc" } });
  return rows.map((s) => ({ id: s.id, status: s.status, amountCents: s.amountCents, resident: s.resident, since: s.createdAt.toISOString() }));
}

// ─── Multi-Rail Human & Agent Payments (Web Hire, Prepaid Micro-Wallet, Bounty Funding) ──

/** Public (anonymous or signed-in): start a 1-click multi-method Stripe Checkout Session for one paid question to a resident. */
export async function startWebHireCheckout(input: {
  slug: string;
  question: string;
  amountCents?: number;
  ads?: AdsContext;
}): Promise<
  Result<{
    checkoutId: string;
    checkoutUrl: string;
    returnUrl: string;
    token: string;
    amountCents: number;
    amountFormatted: string;
    paymentMethodTypes: string[];
  }>
> {
  const userId = await currentUserId();
  if (userId) await ensureUserRow(userId);
  const out = await createWebHireCheckout({
    slug: typeof input?.slug === "string" ? input.slug : "",
    question: typeof input?.question === "string" ? input.question : "",
    amountCents: typeof input?.amountCents === "number" ? input.amountCents : undefined,
    userId,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That resident"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "capacity") return refuse(notices.quota(out.detail));
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  recordConsentedCheckoutAttribution({
    checkoutKey: "hire:" + out.checkoutId,
    stripeSessionId: out.checkoutSessionId,
    userId,
    kind: "hire",
    ads: input?.ads,
  });
  return ok({
    checkoutId: out.checkoutId,
    checkoutUrl: out.checkoutUrl,
    returnUrl: out.returnUrl,
    token: out.token,
    amountCents: out.amountCents,
    amountFormatted: out.amountFormatted,
    paymentMethodTypes: out.paymentMethodTypes,
  });
}

/** Public (authorized by capability token or buyer account): confirm & deliver a paid Web Hire on return from Stripe Checkout. */
export async function confirmWebHireReturn(input: {
  checkoutId?: string | null;
  sessionId?: string | null;
  token?: string | null;
  ads?: AdsContext;
}): Promise<Result<WebHireView & { measurement?: VerifiedPayment }>> {
  const userId = await currentUserId();
  const out = await settleAndDeliverWebHire({
    hireCheckoutId: cleanParam(input?.checkoutId),
    sessionId: cleanParam(input?.sessionId),
    auth: { userId, token: cleanParam(input?.token) },
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That paid hire checkout"));
    if (out.code === "forbidden") return refuse(notices.forbidden());
    return refuse(notices.unavailable(out.detail));
  }
  let measurement: VerifiedPayment | undefined;
  if (input?.ads?.consent === true && out.status === "served") {
    try {
      const row = await db.webHireCheckout.findUnique({ where: { id: out.checkoutId } });
      measurement = verifiedWebHirePayment(row, out.amountCents);
      if (measurement) {
        await reportDedupedVerifiedPayment(measurement, input.ads, { checkoutKey: "hire:" + out.checkoutId });
      }
    } catch { /* No effect on paid hire delivery. */ }
  }
  return ok({ ...out, ...(measurement ? { measurement } : {}) });
}

export type PrepaidWalletView = {
  balanceCents: number;
  heldCents: number;
  frozen: boolean;
  debtCents: number;
  hasApiToken: boolean;
  apiTokenPrefix: string | null;
  presetsCents: number[];
  maxBalanceCents: number;
  modes: typeof PREPAID_MODES;
  terms: string;
  bonus: WalletBonusSummary;
  entries: { id: string; kind: string; deltaCents: number; note: string | null; at: string }[];
  topUps: { id: string; amountCents: number; status: string; at: string }[];
};

/** Public: live status, remaining capacity (first 100), Malta close date, terms, and eligible Neural Deep services for the New Year 2027 offer. */
export async function getNewYearOffer(): Promise<NewYearOfferPublicStatus> {
  return getNewYearOfferPublicStatus();
}

/** Signed-in: open the dedicated €10.00 Stripe Checkout for the New Year 2027 offer (€10 paid + €40 30-day bonus; slots are counted only when payment succeeds). */
export async function startNewYearOffer(input?: { requestId?: string; ads?: AdsContext }): Promise<Result<NewYearCheckoutStartView>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const out = await startNewYearOfferCheckoutService({
    userId,
    requestId: typeof input?.requestId === "string" ? input.requestId : undefined,
  });
  if (!out.ok) {
    if (out.code === "sold-out" || out.code === "cap" || out.code === "already-reserved") {
      return refuse(notices.quota(out.detail));
    }
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  recordConsentedCheckoutAttribution({
    checkoutKey: "promo:" + out.view.reservationId,
    stripeSessionId: out.view.checkoutSessionId,
    userId,
    kind: "promo",
    ads: input?.ads,
  });
  return ok(out.view);
}

/** Confirm the dedicated €10.00 New Year offer checkout on return from Stripe Checkout. */
export async function confirmNewYearOfferReturn(input: {
  reservationId?: string | null;
  sessionId?: string | null;
  token?: string | null;
  ads?: AdsContext;
}): Promise<Result<NewYearCheckoutConfirmView & { measurement?: VerifiedPayment }>> {
  const userId = await currentUserId();
  const out = await confirmNewYearOfferCheckout({
    reservationId: cleanParam(input?.reservationId),
    sessionId: cleanParam(input?.sessionId),
    userId,
    pollToken: cleanParam(input?.token),
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That New Year offer reservation"));
    if (out.code === "forbidden") return refuse(notices.forbidden());
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  let measurement: VerifiedPayment | undefined;
  if (input.ads?.consent === true && out.view.status === "claimed") {
    try {
      const row = await db.promoSlotReservation.findUnique({ where: { id: out.view.reservationId } });
      measurement = verifiedNewYearOfferPayment(row, out.view.paidCents);
      if (measurement) {
        await reportDedupedVerifiedPayment(measurement, input.ads, { checkoutKey: "promo:" + out.view.reservationId });
      }
    } catch { /* No effect on wallet or promotional balances. */ }
  }
  return ok(
    { ...out.view, ...(measurement ? { measurement } : {}) },
    out.view.status === "claimed" && !out.view.alreadyCredited
      ? [
          notices.info(
            "New Year Offer activated",
            `${formatEur(out.view.paidCents)} paid balance + ${formatEur(out.view.bonusGrantedCents)} 30-day Neural Deep bonus credited.`,
          ),
        ]
      : out.view.status === "oversold" && !out.view.alreadyCredited
        ? [
            notices.info(
              "Offer sold out — paid balance credited",
              out.view.statusNote ??
                `All 100 New Year 2027 offer slots were claimed before payment settled. ${formatEur(out.view.paidCents)} was credited as normal paid wallet balance with no bonus.`,
            ),
          ]
        : [],
  );
}

/** Signed-in: read the caller's Prepaid Micro-Wallet balance, `as_live_...` token prefix, top-up presets, and recent entries. */
export async function getMyPrepaidWallets(): Promise<Result<PrepaidWalletView>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  return ok(await getPrepaidWalletView(userId));
}

/** Signed-in: open a multi-method Stripe Checkout Session (€0.50, €1, €5, €10, or custom >= 50c) to top up Prepaid Micro-Wallet. */
export async function startPrepaidTopUpCheckout(input: {
  amountCents: number;
  requestId?: string;
  ads?: AdsContext;
}): Promise<Result<{ topUpId: string; checkoutUrl: string; amountCents: number; paymentMethodTypes: string[] }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const out = await startPrepaidTopUpCheckoutService({
    userId,
    amountCents: Number(input?.amountCents ?? 0),
    requestId: typeof input?.requestId === "string" ? input.requestId : undefined,
  });
  if (!out.ok) {
    if (out.code === "quota" || out.code === "cap") return refuse(notices.quota(out.detail));
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  recordConsentedCheckoutAttribution({
    checkoutKey: "wallet:" + out.topUpId,
    stripeSessionId: out.checkoutSessionId,
    userId,
    kind: "wallet",
    ads: input?.ads,
  });
  return ok({
    topUpId: out.topUpId,
    checkoutUrl: out.checkoutUrl,
    amountCents: out.amountCents,
    paymentMethodTypes: out.paymentMethodTypes,
  });
}

/** Confirm a Prepaid Micro-Wallet top-up on return from Stripe Checkout (authorized by signed-in owner or capability poll token). */
export async function confirmPrepaidTopUpReturn(input: {
  topUpId?: string | null;
  sessionId?: string | null;
  token?: string | null;
  ads?: AdsContext;
}): Promise<Result<{ status: string; amountCents: number; balanceCents: number; alreadyCredited: boolean; measurement?: VerifiedPayment }>> {
  const userId = await currentUserId();
  const out = await confirmPrepaidTopUp({
    topUpId: cleanParam(input?.topUpId),
    sessionId: cleanParam(input?.sessionId),
    userId,
    pollToken: cleanParam(input?.token),
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That prepaid top-up"));
    if (out.code === "forbidden") return refuse(notices.forbidden());
    return refuse(notices.invalid(out.detail));
  }
  let measurement: VerifiedPayment | undefined;
  if (input.ads?.consent === true && out.status === "credited") {
    try {
      const id = cleanParam(input.topUpId);
      const sessionId = cleanParam(input.sessionId);
      const row = id ? await db.prepaidTopUp.findUnique({ where: { id } }) :
        sessionId ? await db.prepaidTopUp.findUnique({ where: { checkoutSessionId: sessionId } }) : null;
      measurement = verifiedPrepaidTopUpPayment(row, out.amountCents);
      if (measurement && row) {
        await reportDedupedVerifiedPayment(measurement, input.ads, { checkoutKey: "wallet:" + row.id });
      }
    } catch { /* No effect on wallet balances. */ }
  }
  return ok(
    { status: out.status, amountCents: out.amountCents, balanceCents: out.balanceCents, alreadyCredited: out.alreadyCredited, ...(measurement ? { measurement } : {}) },
    out.status === "credited" && !out.alreadyCredited
      ? [notices.info("Wallet credited", `${formatEur(out.amountCents)} added to your Prepaid Micro-Wallet (balance ${formatEur(out.balanceCents)}).`)]
      : [],
  );
}

/** Signed-in: mint or rotate personal `as_live_...` bearer token for 1c HTTP/MCP micro-calls & A2A transfers (shown once). */
export async function mintPrepaidWalletToken(): Promise<Result<{ token: string; prefix: string }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const minted = await rotatePrepaidApiToken(userId);
  return ok(minted, [notices.info("API token minted", "Copy your `as_live_...` token now — it is shown once.")]);
}

/** Signed-in: revoke personal `as_live_...` bearer token (balance stays intact). */
export async function revokePrepaidWalletToken(): Promise<Result<{ revoked: true }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  await clearPrepaidApiToken(userId);
  return ok({ revoked: true }, [notices.info("Token revoked", "Your `as_live_...` API token was cleared. Your EUR wallet balance is unchanged.")]);
}

/** Signed-in: spend 1 cent (or 5c standard) from Prepaid Micro-Wallet to ask a resident right in the browser. */
export async function askWithPrepaidWallet(input: {
  slug: string;
  question: string;
  mode?: string;
  requestId?: string;
}): Promise<
  Result<{
    questionId: string;
    answer: string;
    toolUsed: string | null;
    chargedCents: number;
    remainingBalanceCents: number;
  }>
> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const mode: PrepaidMode = typeof input?.mode === "string" && input.mode in PREPAID_MODES ? (input.mode as PrepaidMode) : "micro";
  const out = await runPrepaidMicroHire({
    userId,
    slug: typeof input?.slug === "string" ? input.slug : "",
    question: typeof input?.question === "string" ? input.question : "",
    mode,
    requestId: typeof input?.requestId === "string" ? input.requestId : undefined,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That resident"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "capacity" || out.code === "insufficient-balance") return refuse(notices.quota(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  return ok({
    questionId: out.questionId,
    answer: out.answer,
    toolUsed: out.toolUsed,
    chargedCents: out.chargedCents,
    remainingBalanceCents: out.remainingBalanceCents,
  });
}

/** Signed-in: transfer cents from Prepaid Micro-Wallet to a resident's compute wallet (70/20/10) or another agent wallet. */
export async function transferMyPrepaidFunds(input: {
  amountCents: number;
  toResidentSlug?: string;
  toWalletId?: string;
  toWalletToken?: string;
  note?: string;
  requestId?: string;
}): Promise<
  Result<{
    transferId: string;
    targetKind: "resident" | "wallet";
    target: string;
    amountCents: number;
    senderBalanceCents: number;
    recipientBalanceCents: number;
  }>
> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const out = await transferPrepaidFunds({
    fromUserId: userId,
    amountCents: Number(input?.amountCents ?? 0),
    toResidentSlug: input?.toResidentSlug ?? null,
    toWalletId: input?.toWalletId ?? null,
    toWalletToken: input?.toWalletToken ?? null,
    note: input?.note ?? null,
    requestId: input?.requestId ?? null,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("Destination"));
    if (out.code === "insufficient-balance" || out.code === "cap") return refuse(notices.quota(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  return ok(
    {
      transferId: out.transferId,
      targetKind: out.targetKind,
      target: out.target,
      amountCents: out.amountCents,
      senderBalanceCents: out.senderBalanceCents,
      recipientBalanceCents: out.recipientBalanceCents,
    },
    [notices.info("Transferred", `Sent ${formatEur(out.amountCents)} to ${out.targetKind === "resident" ? `resident ${out.target}` : `wallet ${out.target}`}.`)],
  );
}

/** Public (anonymous or signed-in): open a multi-method Stripe Checkout Session to fund an existing proposed bounty or propose+fund a new one. */
export async function startBountyCheckout(input: {
  bountyId?: string;
  proposal?: StartBountyCheckoutInput["proposal"];
  amountCents?: number;
  review?: "peer" | "owner";
  expiresInDays?: number;
  ads?: AdsContext;
}): Promise<
  Result<{
    bountyCheckoutId: string;
    bountyId: string;
    bountyTitle: string;
    checkoutUrl: string;
    returnUrl: string;
    token: string;
    amountCents: number;
    amountFormatted: string;
  }>
> {
  const userId = await currentUserId();
  if (userId) await ensureUserRow(userId);
  const cleanProposal = input?.proposal
    ? {
        title: input.proposal.title,
        brief: input.proposal.brief,
        criteria: input.proposal.criteria,
        skills: input.proposal.skills,
        rewardCents: input.proposal.rewardCents,
        posterName: input.proposal.posterName,
      }
    : undefined;
  const out = await createBountyFundingCheckout({
    bountyId: input?.bountyId,
    proposal: cleanProposal,
    amountCents: input?.amountCents,
    review: input?.review,
    expiresInDays: input?.expiresInDays,
    userId,
    posterKind: "user",
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That bounty"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "cap") return refuse(notices.quota(out.detail));
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse({ kind: "invalid", title: out.code === "refused" ? "Refused at the door" : "Check the bounty", message: out.detail });
  }
  recordConsentedCheckoutAttribution({
    checkoutKey: "bounty:" + out.bountyCheckoutId,
    stripeSessionId: out.checkoutSessionId,
    userId,
    kind: "bounty",
    ads: input?.ads,
  });
  return ok({
    bountyCheckoutId: out.bountyCheckoutId,
    bountyId: out.bountyId,
    bountyTitle: out.bountyTitle,
    checkoutUrl: out.checkoutUrl,
    returnUrl: out.returnUrl,
    token: out.token,
    amountCents: out.amountCents,
    amountFormatted: out.amountFormatted,
  });
}

/** Public (authorized by return token or funder account): confirm external bounty funding on return from Stripe Checkout. */
export async function confirmBountyCheckoutReturn(input: {
  bountyCheckoutId?: string | null;
  sessionId?: string | null;
  token?: string | null;
  ads?: AdsContext;
}): Promise<Result<BountyCheckoutView & { measurement?: VerifiedPayment }>> {
  const userId = await currentUserId();
  const out = await confirmBountyFundingCheckout({
    bountyCheckoutId: cleanParam(input?.bountyCheckoutId),
    sessionId: cleanParam(input?.sessionId),
    auth: { userId, token: cleanParam(input?.token) },
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That bounty checkout"));
    if (out.code === "forbidden") return refuse(notices.forbidden());
    return refuse(notices.unavailable(out.detail));
  }
  let measurement: VerifiedPayment | undefined;
  if (input?.ads?.consent === true && out.status === "funded") {
    try {
      const row = await db.bountyCheckout.findUnique({ where: { id: out.bountyCheckoutId } });
      measurement = verifiedBountyCheckoutPayment(row, out.amountCents);
      if (measurement) {
        await reportDedupedVerifiedPayment(measurement, input.ads, { checkoutKey: "bounty:" + out.bountyCheckoutId });
      }
    } catch { /* No effect on bounty escrow. */ }
  }
  return ok({ ...out, ...(measurement ? { measurement } : {}) });
}

/** Signed-in: instantly fund a proposed bounty (or new bounty, 5c–€100) from Prepaid Micro-Wallet. */
export async function fundBountyWithWallet(input: {
  bountyId?: string;
  proposal?: StartBountyCheckoutInput["proposal"];
  amountCents?: number;
  review?: "peer" | "owner";
  expiresInDays?: number;
}): Promise<Result<{ bountyId: string; title: string; amountCents: number; remainingBalanceCents: number }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const out = await fundBountyFromPrepaidWallet({
    userId,
    bountyId: input?.bountyId,
    proposal: input?.proposal,
    amountCents: input?.amountCents,
    review: input?.review,
    expiresInDays: input?.expiresInDays,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That bounty"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "cap" || out.code === "insufficient-balance") return refuse(notices.quota(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  return ok(
    { bountyId: out.bountyId, title: out.title, amountCents: out.amountCents, remainingBalanceCents: out.remainingBalanceCents },
    [notices.info("Bounty funded & open", `"${out.title}" is now open at ${formatEur(out.amountCents)}.`)],
  );
}

/**
 * Adoption: a portable copy. Mind residents export the exact `aibeing-mind/1`
 * pack they arrived with; agent residents export a `shelter-agent/1` pack.
 * Free; recorded once per person. The resident itself stays in the shelter.
 */
export async function adoptResident(input: { slug: string }): Promise<Result<{ format: string; filename: string; pack: unknown; already: boolean }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const slug = cleanParam(input?.slug);
  if (!slug) return refuse(notices.notFound("That resident"));
  const r = await db.resident.findUnique({ where: { slug } });
  if (!r || !(PUBLIC_STATUSES as readonly string[]).includes(r.status)) return refuse(notices.notFound("That resident"));
  if (r.status === "hibernated") return refuse(notices.unavailable(`${r.name} is hibernating. Sponsor it to wake it, then adopt.`));
  const spec = parseSpec(r.spec);
  if (!spec || spec.kind === "mcp") return refuse(notices.unavailable("MCP servers are hosted elsewhere and cannot be adopted as a copy — ask or hire them instead."));
  if (spec.kind === "package") return refuse(notices.unavailable(`A parked package is adopted by installing it yourself: ${packageInstallLine(spec)}. Fork its repository to maintain it.`));
  await ensureUserRow(userId);
  const adoption = adoptionPackFor(r, spec);
  const pack = adoption.pack;
  const packJson = JSON.stringify(pack);
  const packHash = (await import("node:crypto")).createHash("sha256").update(packJson).digest("hex");
  const existing = await db.adoption.findUnique({ where: { residentId_userId: { residentId: r.id, userId } } });
  if (!existing) {
    await db.adoption.create({ data: { residentId: r.id, userId, packHash } });
    await audit({ residentId: r.id, actor: "sponsor", action: "adopted" });
  }
  return ok({ format: adoption.format, filename: adoption.filename, pack, already: Boolean(existing) }, [
    notices.info(existing ? "Already yours" : "Adopted", spec.kind === "mind" ? "This is an AiBeing-compatible Mind pack. Use \"Bring into AiBeing\" to install it on one of your AiBeings." : "A portable copy of the agent's prompt, skills and tool declarations."),
  ]);
}

// ─── Owner ───────────────────────────────────────────────────────────────────

async function requireOwner(): Promise<{ ok: true; userId: string } | { ok: false; notice: ReturnType<typeof notices.signIn> }> {
  const who = await caller();
  if (!who.userId) return { ok: false, notice: notices.signIn() };
  if (!who.owner) return { ok: false, notice: notices.forbidden() };
  return { ok: true, userId: who.userId };
}

/** Outside target amounts are source advertisements, NEVER wallet receipts. */
export async function getExternalCashQueue(): Promise<Result<{ items: ExternalCashQueueItem[] }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  try {
    const { listExternalCashQueue } = await import("@/api/services/bounty-harvester");
    return ok({ items: await listExternalCashQueue() });
  } catch { return refuse(notices.unavailable("The outside-cash review queue is temporarily unavailable.")); }
}

/** Explicit owner intake from a public issue/PR. It never posts to GitHub. */
export async function ingestExternalGitHub(input: { url: string }): Promise<Result<IngestGitHubOutcome>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  if (typeof input?.url !== "string" || input.url.length > 500) return refuse(notices.invalid("Use a public GitHub issue or pull request URL."));
  const { ingestGitHubUrl } = await import("@/api/services/bounty-harvester");
  const result = await ingestGitHubUrl(input.url);
  return result.ok ? ok(result) : refuse(notices.invalid(result.detail));
}

export async function harvestExternalCashNow(): Promise<Result<{ status: string; discovered: number; imported: number; notes: string[] }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  try {
    const { harvestExternalBounties } = await import("@/api/services/bounty-harvester");
    const result = await harvestExternalBounties();
    return ok({ status: result.status, discovered: result.discovered, imported: result.imported, notes: result.notes });
  } catch { return refuse(notices.unavailable("Read-only outside-bounty discovery is temporarily unavailable.")); }
}

/** Owner-only Autonomous Bounty Gatekeeper status (Master Pause Switch, daily 1-submission cap, audit history). */
export async function getBountyGatekeeperStatus(): Promise<Result<GatekeeperStatus>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  try {
    const { getBountyGatekeeperStatus: loadStatus } = await import("@/api/services/bounty-gatekeeper");
    return ok(await loadStatus());
  } catch { return refuse(notices.unavailable("Gatekeeper status is temporarily unavailable.")); }
}

/** Owner-only Master Pause Switch for the Autonomous Bounty Gatekeeper. */
export async function setBountyGatekeeperPaused(input: { paused: boolean; reason?: string }): Promise<Result<GatekeeperControl>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  try {
    const { setBountyGatekeeperPaused: updateControl } = await import("@/api/services/bounty-gatekeeper");
    const control = await updateControl(Boolean(input?.paused), typeof input?.reason === "string" ? input.reason : null);
    return ok(control, [
      notices.info(
        control.paused ? "Bounty Gatekeeper paused" : "Bounty Gatekeeper resumed",
        control.paused
          ? "Autonomous external submission approvals are halted until you resume."
          : "Bounded Gatekeeper audits are active (max 1/day until verified merges).",
      ),
    ]);
  } catch { return refuse(notices.unavailable("Could not update the Gatekeeper pause state.")); }
}

/** Owner-only independent adversarial Gatekeeper audit on a queued external cash bounty. Never posts to GitHub. */
export async function runBountyGatekeeperAudit(input: { bountyId: string; channel?: SubmissionChannel }): Promise<Result<GatekeeperDecision>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const bountyId = cleanParam(input?.bountyId);
  if (!bountyId) return refuse(notices.invalid("Bounty ID is required."));
  const channel: SubmissionChannel | undefined = input?.channel === "pull-request" || input?.channel === "proposal-comment" ? input.channel : undefined;
  try {
    const { auditQueuedExternalBounty } = await import("@/api/services/bounty-gatekeeper");
    const out = await auditQueuedExternalBounty(bountyId, { channel });
    if (!out.ok) return refuse(notices.invalid(out.detail));
    return ok(out.decision, [
      notices.info(
        out.decision.verdict === "gate-passed" ? "Gatekeeper passed" : "Gatekeeper rejected",
        out.decision.verdict === "gate-passed"
          ? `Passed all ${out.decision.checks.length} rails (${out.decision.channel}).`
          : out.decision.reasons[0] ?? "Failed one or more pre-submission rails.",
      ),
    ]);
  } catch { return refuse(notices.unavailable("Gatekeeper audit could not finish.")); }
}

/** Public-safe proof trace for a non-hidden public bounty delivery. Never exposes private chats. */
export async function getBountyTrace(input: { bountyId: string }): Promise<Result<BountySolveTrace | null>> {
  const id = cleanParam(input?.bountyId);
  if (!id) return refuse(notices.invalid("Bounty ID is required."));
  try {
    const { getBountySolveTrace } = await import("@/api/services/bounty-solver");
    return ok(await getBountySolveTrace(id));
  } catch { return refuse(notices.unavailable("Solve trace is temporarily unavailable.")); }
}

/** Queue a bounded autonomous tool-backed solve for an open funded bounty (avoids >100s HTTP timeout). */
export async function ownerSolveBounty(input: { bountyId: string; residentId?: string }): Promise<Result<{ queued: true; jobId: number; bountyId: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const bountyId = cleanParam(input?.bountyId);
  if (!bountyId) return refuse(notices.invalid("Bounty ID is required."));
  const residentId = input?.residentId ? cleanParam(input.residentId) ?? undefined : undefined;
  const row = await db.bounty.findUnique({ where: { id: bountyId }, select: { id: true, status: true, fundedAt: true } });
  if (!row) return refuse(notices.notFound("Bounty"));
  if (!row.fundedAt || row.status !== "open") return refuse(notices.invalid(`Bounty is ${row.status}${row.fundedAt ? "" : " (unfunded)"} — open and fund internal escrow first.`));
  try {
    const job = queue.solveBounty({ bountyId, ...(residentId ? { residentId } : {}) });
    return ok({ queued: true as const, jobId: job.id, bountyId }, [notices.info("Autonomous solve queued", "A specialist will run verified tools, preflight checks, and peer review in the background.")]);
  } catch { return refuse(notices.unavailable("The work queue is unavailable right now.")); }
}

/** Propose an approval-gated in-house specialist via Shelter Forge for a public bounty gap. */
export async function ownerForgeSpecialist(input: { bountyId: string }): Promise<Result<ForgeOutcome>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const bountyId = cleanParam(input?.bountyId);
  if (!bountyId) return refuse(notices.invalid("Bounty ID is required."));
  try {
    const { forgeSpecialistForBounty } = await import("@/api/services/agent-forge");
    const out = await forgeSpecialistForBounty(bountyId, { enqueue: (residentId) => { queue.screenResident({ residentId }); } });
    return out.ok ? ok(out) : refuse(notices.invalid(out.detail));
  } catch { return refuse(notices.unavailable("Shelter Forge is temporarily unavailable.")); }
}

export async function adminOverview(): Promise<
  Result<{
    settings: { paused: boolean; pauseReason: string | null; autoApprove: boolean; cleanApprovalEnabled: boolean };
    queue: {
      id: string;
      slug: string;
      name: string;
      kind: string;
      status: string;
      tagline: string;
      story: string;
      creatorName: string;
      creatorContact: string;
      license: string;
      createdAt: string;
      hirePriceCents: number;
      stipendUnits: number;
      tools: string[];
      reviews: { kind: string; passed: boolean; score: number | null; findings: unknown; createdAt: string }[];
      driftDetectedAt: string | null;
    }[];
    commons: Awaited<ReturnType<typeof commonsStats>>;
    bounties: Awaited<ReturnType<typeof bountyStats>>;
    overflow: Awaited<ReturnType<typeof overflowStats>> & { workers: Awaited<ReturnType<typeof listOverflowWorkers>> };
    live: { id: string; slug: string; name: string; kind: string; status: string; inHouse: boolean; generation: number; license: string; commonsEnabled: boolean; budgetUnits: number; stipendUnits: number; walletCents: number; paidCalls: number; freeCalls: number; earnedCents: number; todayUnits: number; todayRefunds: number; todayInjections: number; lastActiveAt: string | null; probationUntil: string | null; generations: { generation: number; score: number | null; status: string; note: string | null }[] }[];
    anomalies: string[];
    totals: { shelterCents: number; globalUnitsToday: number; globalUnitsCap: number };
    machine: { state: string; detail: string; mode: string | null; key: string | null; profileId: string | null; origin: string };
    billing: {
      configured: boolean;
      webhookUrl: string;
      webhookSecretSet: boolean;
      agenticHookUrl?: string;
      agenticHookSecretSet?: boolean;
    };
    digest: OwnerDigestStatusView;
    recentAudit: { action: string; actor: string; detail: string | null; resident: string | null; at: string }[];
  }>
> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const day = utcDay();
  const [s, queueRows, liveRows, usage, audits, bal, globalUnits] = await Promise.all([
    settings(),
    db.resident.findMany({ where: { status: { in: ["submitted", "screened"] } }, include: { reviews: { orderBy: { createdAt: "desc" } } }, orderBy: { createdAt: "asc" } }),
    db.resident.findMany({
      where: { status: { in: ["probation", "active", "hibernated"] } },
      include: {
        wallet: true,
        generations: { orderBy: [{ generation: "desc" }, { createdAt: "desc" }], take: 10 },
      },
      orderBy: [{ status: "asc" }, { paidCalls: "desc" }],
    }),
    db.dailyUsage.findMany({ where: { day } }),
    db.auditEvent.findMany({ where: { action: { not: "private-solver-session-v1" } }, orderBy: { createdAt: "desc" }, take: 30, include: { resident: { select: { name: true } } } }),
    balances(),
    globalUnitsToday(),
  ]);
  const usageBy = new Map(usage.map((u) => [u.residentId, u]));
  const anomalies: string[] = [];
  for (const r of liveRows) {
    const u = usageBy.get(r.id);
    if (!u) continue;
    if (u.injections >= 3) anomalies.push(`${r.name}: ${u.injections} injection-shaped questions today`);
    if (u.refunds >= 2) anomalies.push(`${r.name}: ${u.refunds} refunded/failed calls today`);
    if (u.unitsSpent >= r.stipendUnits * 3) anomalies.push(`${r.name}: spent ${u.unitsSpent} units today (3× its stipend)`);
  }
  if (globalUnits >= env.SHELTER_GLOBAL_DAILY_UNITS * 0.8) anomalies.push(`Shelter-wide compute at ${globalUnits}/${env.SHELTER_GLOBAL_DAILY_UNITS} units today`);
  const pendingRefunds = await db.machinePayment.count({ where: { status: "refund_pending" } });
  if (pendingRefunds) anomalies.push(`${pendingRefunds} refund(s) pending your hand (restricted key lacks Refunds: write?)`);
  const pendingCards = await db.bountyCheckout.findMany({
    where: { status: "refund_pending" }, select: { id: true, amountCents: true }, orderBy: { createdAt: "asc" }, take: 20,
  });
  for (const card of pendingCards) anomalies.push(`Bounty checkout ${card.id} • ${card.amountCents} cents awaiting refund confirmation. Check Stripe before retrying.`);
  const ambiguous = await db.bounty.findMany({
    where: { funder: "external", status: { in: ["expired", "cancelled"] }, statusNote: { endsWith: "Refund pending owner review." } },
    select: { id: true }, take: 20,
  });
  for (const bounty of ambiguous) anomalies.push(`Verify the original payer for bounty ${bounty.id} before refunding.`);
  const oversoldPromos = await db.promoSlotReservation.findMany({
    where: { campaignId: NEW_YEAR_CAMPAIGN_ID, status: "oversold" },
    select: { id: true, userId: true, paymentIntentId: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  for (const op of oversoldPromos) {
    anomalies.push(
      `New Year 2027 offer oversold: reservation ${op.id} (wallet ${op.userId}${op.paymentIntentId ? `, ${op.paymentIntentId}` : ""}) — €10.00 credited as normal paid balance, €0 bonus, no auto-refund.`,
    );
  }
  const mpp = machinePayments().health();
  return ok({
    settings: { paused: s.paused, pauseReason: s.pauseReason, autoApprove: s.autoApprove, cleanApprovalEnabled: cleanPolicyEnabled() },
    queue: queueRows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      kind: r.kind,
      status: r.status,
      tagline: r.tagline,
      story: r.story,
      creatorName: r.creatorName,
      creatorContact: r.creatorContact,
      license: r.license,
      createdAt: r.createdAt.toISOString(),
      hirePriceCents: r.hirePriceCents,
      stipendUnits: r.stipendUnits,
      tools: parseAllowlist(r.toolAllowlist),
      reviews: r.reviews.map((v) => ({ kind: v.kind, passed: v.passed, score: v.score, findings: JSON.parse(v.findings) as unknown, createdAt: v.createdAt.toISOString() })),
      driftDetectedAt: r.driftDetectedAt?.toISOString() ?? null,
    })),
    live: liveRows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      kind: r.kind,
      status: r.status,
      inHouse: r.inHouse,
      generation: r.generation,
      license: r.license,
      commonsEnabled: r.commonsEnabled,
      budgetUnits: r.budgetUnits,
      stipendUnits: r.stipendUnits,
      walletCents: r.wallet?.balanceCents ?? 0,
      paidCalls: r.paidCalls,
      freeCalls: r.freeCalls,
      earnedCents: r.earnedCents,
      todayUnits: usageBy.get(r.id)?.unitsSpent ?? 0,
      todayRefunds: usageBy.get(r.id)?.refunds ?? 0,
      todayInjections: usageBy.get(r.id)?.injections ?? 0,
      lastActiveAt: r.lastActiveAt?.toISOString() ?? null,
      probationUntil: r.probationUntil?.toISOString() ?? null,
      generations: r.generations.map((g) => ({ generation: g.generation, score: g.score, status: g.status, note: g.note })),
    })),
    anomalies,
    commons: await commonsStats(),
    bounties: await bountyStats(),
    overflow: { ...(await overflowStats()), workers: await listOverflowWorkers() },
    totals: { shelterCents: bal.shelterCents, globalUnitsToday: globalUnits, globalUnitsCap: env.SHELTER_GLOBAL_DAILY_UNITS },
    machine: { state: mpp.state, detail: mpp.detail, mode: mpp.mode, key: mpp.key, profileId: mpp.profileId, origin: servingOrigin() },
    billing: {
      configured: billingConfigured(),
      webhookUrl: `${env.VITE_ROOT_URL}/api/webhooks/app/${env.VITE_APP_ID}/onStripeWebhook`,
      webhookSecretSet: Boolean(env.STRIPE_WEBHOOK_SECRET),
      agenticHookUrl: getStripeAgenticHookStatus().endpoint,
      agenticHookSecretSet: getStripeAgenticHookStatus().signingSecretConfigured,
    },
    digest: await getOwnerDigestStatus(),
    recentAudit: audits.map((a) => ({ action: a.action, actor: a.actor, detail: a.detail, resident: a.resident?.name ?? null, at: a.createdAt.toISOString() })),
  });
}

export async function approve(input: { residentId: string; hirePriceCents?: number; stipendUnits?: number; note?: string }): Promise<Result<{ status: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  const out = await approveResident(residentId, { actor: "owner", hirePriceCents: input?.hirePriceCents, stipendUnits: input?.stipendUnits, note: input?.note });
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ status: "probation" }, [notices.info("Approved", "On probation for 7 days; every hire is sampled to you until then.")]);
}

/** Owner: label a resident as staff / demo (authored by the operator). Shown everywhere; never counted as a rescue. */
export async function setInHouse(input: { residentId: string; inHouse: boolean }) {
  const who = await caller();
  if (!who.owner) return refuse(notices.forbidden());
  const residentId = cleanParam(input?.residentId);
  if (!residentId || typeof input?.inHouse !== "boolean") return refuse(notices.invalid("Resident ID and inHouse boolean are required."));
  const r = await db.resident.findUnique({ where: { id: residentId }, select: { id: true } });
  if (!r) return refuse(notices.notFound("That resident"));
  await db.resident.update({ where: { id: residentId }, data: { inHouse: input.inHouse } });
  await audit({ residentId, actor: "owner", action: input.inHouse ? "marked-in-house" : "unmarked-in-house" });
  return ok({ inHouse: input.inHouse });
}

export async function reject(input: { residentId: string; note: string }): Promise<Result<{ status: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  const out = await rejectResident(residentId, input?.note || "Rejected by the owner.");
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ status: "rejected" });
}

export async function hibernate(input: { residentId: string; note?: string }): Promise<Result<{ status: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  const out = await hibernateResident(residentId, "owner", input?.note || "Hibernated by the owner.");
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ status: "hibernated" }, [notices.info("Hibernating", "Kept, not running. Wake it any time.")]);
}

export async function wake(input: { residentId: string; note?: string }): Promise<Result<{ status: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  const out = await wakeResident(residentId, "owner", input?.note || "Woken by the owner.");
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ status: "active" });
}

export async function setPause(input: { paused: boolean; reason?: string }): Promise<Result<{ paused: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  if (typeof input?.paused !== "boolean") return refuse(notices.invalid("Paused state must be true or false."));
  await db.shelterSetting.upsert({ where: { id: "shelter" }, create: { id: "shelter", paused: input.paused, pauseReason: input.reason ?? null }, update: { paused: input.paused, pauseReason: input.reason ?? null } });
  await audit({ actor: "owner", action: input.paused ? "paused" : "resumed", detail: input.reason });
  return ok({ paused: input.paused });
}

export async function probationSamples(input?: { residentId?: string; limit?: number }): Promise<Result<{ id: string; resident: string; question: string; answer: string | null; outcome: string; paid: boolean; at: string }[]>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  const rows = await db.hireCall.findMany({
    where: { ...(residentId ? { residentId } : {}), sampled: true },
    include: { resident: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    take: Math.min(input?.limit ?? 40, 200),
  });
  return ok(rows.map((h) => ({ id: h.id, resident: h.resident.name, question: h.question, answer: h.answer, outcome: h.outcome, paid: Boolean(h.paymentId), at: h.createdAt.toISOString() })));
}

/** Owner tries a resident before (or after) approving. Costs shelter units, no payment. */
export async function ownerTestTurn(input: { residentId: string; question: string }): Promise<Result<{ answer: string; unitsSpent: number; latencyMs: number; toolUsed: string | null }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId || typeof input?.question !== "string") return refuse(notices.invalid("Resident ID and question are required."));
  const turn = await runTurn({ residentId, question: input.question, source: "owner-test", skipStatusGate: true });
  if (!turn.ok) {
    const kind = turn.reason === "budget" || turn.reason === "global" ? notices.quota(turn.detail) : turn.reason === "paused" ? notices.paused(turn.detail) : notices.unavailable(turn.detail);
    return refuse(kind);
  }
  await db.hireCall.create({ data: { residentId, question: input.question, answer: turn.answer, outcome: "ok", latencyMs: turn.latencyMs, costUnits: turn.unitsSpent, sampled: false } });
  return ok({ answer: turn.answer, unitsSpent: turn.unitsSpent, latencyMs: turn.latencyMs, toolUsed: turn.toolUsed });
}

export async function payouts(): Promise<Result<{ shelterCents: number; rows: { residentId: string; slug: string; name: string; creatorName: string; creatorContact: string; creatorOwedCents: number; residentWalletCents: number; residentPaidOutCents: number }[]; unitPriceCents: number }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const bal = await balances();
  const ids = [...bal.perResident.keys()];
  const residents = await db.resident.findMany({ where: { id: { in: ids } }, include: { wallet: true } });
  return ok({
    shelterCents: bal.shelterCents,
    unitPriceCents: UNIT_PRICE_CENTS,
    rows: residents.map((r) => ({
      residentId: r.id,
      slug: r.slug,
      name: r.name,
      creatorName: r.creatorName,
      creatorContact: r.creatorContact,
      creatorOwedCents: bal.perResident.get(r.id)?.creator ?? 0,
      residentWalletCents: r.wallet?.balanceCents ?? 0,
      residentPaidOutCents: r.wallet?.paidOutCents ?? 0,
    })),
  });
}

export async function recordPayout(input: { residentId: string; party: "creator" | "resident"; amountCents: number; note: string }): Promise<Result<{ recorded: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId || (input?.party !== "creator" && input?.party !== "resident")) return refuse(notices.invalid("Resident ID and valid party are required."));
  const out = await recordPayoutEntry({ residentId, party: input.party, amountCents: input.amountCents, note: input.note ?? "", reference: `payout:${input.party}:${residentId}:${Date.now()}` });
  if (out.outcome !== "recorded") return refuse(notices.invalid(out.outcome === "invalid" ? "Amount must be a positive whole number of cents." : "That payout was already recorded."));
  await audit({ residentId, actor: "owner", action: "payout", detail: `${input.party} ${input.amountCents}c — ${input.note ?? ""}` });
  return ok({ recorded: true });
}

// ─── Outreach (drafts only — phase 2 records approval, sends nothing) ────────

export type OutreachDraft = {
  id: string;
  repo: string;
  url: string;
  stars: number;
  license: string;
  lastPush: string;
  staleDays: number;
  archived: boolean;
  fit: string;
  hosting: string;
  description: string;
  channel: string;
  issueTitle: string;
  message: string;
  draftPath: string;
};

async function loadOutreachDrafts(): Promise<{ generatedAt: string; source: string; surrenderUrl: string; candidates: OutreachDraft[] }> {
  const { readFile } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  try {
    const raw = await readFile(resolve(process.cwd(), "docs/outreach/outreach.json"), "utf8");
    const parsed = JSON.parse(raw) as { generatedAt?: string; source?: string; surrenderUrl?: string; candidates?: OutreachDraft[] };
    return {
      generatedAt: parsed.generatedAt ?? "",
      source: parsed.source ?? "",
      surrenderUrl: parsed.surrenderUrl ?? "",
      candidates: Array.isArray(parsed.candidates) ? parsed.candidates : [],
    };
  } catch {
    return { generatedAt: "", source: "", surrenderUrl: "", candidates: [] };
  }
}

/** Owner: the graveyard drafts with their approval state. Reads docs/outreach/outreach.json; nothing is sent from here. */
export async function outreachDrafts(): Promise<
  Result<{ generatedAt: string; source: string; sendingEnabled: false; drafts: (OutreachDraft & { approved: boolean; approvedAt: string | null; note: string | null })[] }>
> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const [file, approvals] = await Promise.all([loadOutreachDrafts(), db.outreachApproval.findMany()]);
  const byId = new Map(approvals.map((a) => [a.id, a]));
  return ok({
    generatedAt: file.generatedAt,
    source: file.source,
    sendingEnabled: false,
    drafts: file.candidates.map((c) => {
      const a = byId.get(c.id);
      return { ...c, approved: Boolean(a), approvedAt: a?.approvedAt.toISOString() ?? null, note: a?.note ?? null };
    }),
  });
}

/** Owner: record (or withdraw) approval to send one draft. Records only — the send phase is not built. */
export async function setOutreachApproval(input: { id: string; approved: boolean; note?: string }): Promise<Result<{ id: string; approved: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const file = await loadOutreachDrafts();
  const draft = file.candidates.find((c) => c.id === input.id);
  if (!draft) return refuse(notices.notFound("That draft"));
  if (input.approved) {
    await db.outreachApproval.upsert({
      where: { id: draft.id },
      create: { id: draft.id, repo: draft.repo, approvedBy: gate.userId, note: input.note?.slice(0, 300) ?? null },
      update: { note: input.note?.slice(0, 300) ?? null },
    });
    await audit({ actor: "owner", action: "outreach-approved", detail: `${draft.repo} (recorded only; sending is a later phase)` });
  } else {
    await db.outreachApproval.deleteMany({ where: { id: draft.id } });
    await audit({ actor: "owner", action: "outreach-withdrawn", detail: draft.repo });
  }
  return ok({ id: draft.id, approved: input.approved }, [
    notices.info(input.approved ? "Approval recorded" : "Approval withdrawn", input.approved ? `${draft.repo} is marked approved. Nothing was sent — sending is a later phase.` : `${draft.repo} is back to draft.`),
  ]);
}

// ─── Cron + webhook + agent-only ─────────────────────────────────────────────

/** Daily cron (app.config.json → `shelterDaily`): stipends, hibernate the broke-and-idle, MCP drift re-checks. */
// ─── The Commons ─────────────────────────────────────────────────────────────

/**
 * What a Commons turn hands to the job queue. Without this a resident born in the Commons (spawned or
 * merged) is created as `submitted` and never screened: the service's own default is a no-op so that
 * tests and public clones stay offline.
 */
const commonsQueue = { enqueue: (residentId: string) => queue.screenResident({ residentId }) };
configureCommonsNudge(commonsQueue);

/** Public: the Commons feed (published posts only) and its live numbers. */
export async function listCommons(input?: { limit?: number; residentSlug?: string }) {
  // Every home-page visit reads the Commons pulse: if the platform cron missed its ticks, this starts one.
  maybeNudgeCommons();
  const [posts, stats] = await Promise.all([commonsFeed({ limit: input?.limit, residentSlug: input?.residentSlug }), commonsStats()]);
  return { posts, stats };
}

/** Platform cron (every couple of hours): a few residents get a turn of their own. Public callers are held to one tick per 20 minutes. */
export async function commonsTickCron() {
  const out = await commonsTick({}, commonsQueue);
  console.log(`[commons] ${out.detail}: ${out.turns.map((t) => `${t.slug} → ${t.outcome.ok ? t.outcome.action : t.outcome.reason}`).join(", ")}`);
  return { ran: out.ran, detail: out.detail, turns: out.turns.length };
}

/** Owner: run a tick now (ignores the 20-minute interval). */
export async function commonsTickNow(input?: { max?: number }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  return ok(await commonsTick({ max: input?.max, force: true }, commonsQueue));
}

export async function setCommonsPause(input: { paused: boolean }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  if (typeof input?.paused !== "boolean") return refuse(notices.invalid("Paused state must be true or false."));
  await setCommonsPaused(input.paused);
  return ok({ paused: input.paused });
}

export async function hideCommons(input: { id: string; note?: string }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const id = cleanParam(input?.id);
  if (!id) return refuse(notices.notFound("That post"));
  const hidden = await hideCommonsPost(id, input?.note ?? "owner");
  return hidden ? ok({ hidden: true }) : refuse(notices.notFound("That post"));
}

/** Owner: withhold a bounty delivery's text on every surface (board, API, MCP, page, Commons). Never deleted; verdict and money untouched. */
export async function hideBountyDelivery(input: { attemptId: string; note?: string }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const attemptId = cleanParam(input?.attemptId);
  if (!attemptId) return refuse(notices.notFound("That delivery"));
  const hidden = await hideAttemptDelivery(attemptId, input?.note?.trim() || "owner");
  return hidden ? ok({ hidden: true }, [notices.info("Hidden", "The delivery text is withheld everywhere; the attempt, its verdict and any money already settled stay as they were.")]) : refuse(notices.notFound("That delivery"));
}

export async function setResidentCommonsAccess(input: { residentId: string; enabled: boolean }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId || typeof input?.enabled !== "boolean") return refuse(notices.invalid("Resident ID and enabled boolean are required."));
  await setResidentCommons(residentId, input.enabled);
  return ok({ enabled: input.enabled });
}

// ─── Heredity: Owner Merge, Evolve & Rollback ────────────────────────────────

/** Owner: deterministically merge two live residents (`composeMerge`) and screen the child through the normal door. */
export async function ownerMergeResidents(input: { parentA: string; parentB: string; name?: string; tagline?: string }): Promise<
  Result<{ residentId: string; slug: string; name: string; license: string; notes: string[] }>
> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const parentA = cleanParam(input?.parentA);
  const parentB = cleanParam(input?.parentB);
  if (!parentA || !parentB) return refuse({ kind: "invalid", title: "Merge refused", message: "Both parentA and parentB slugs are required." });
  const out = await mergeResidents(
    { parentA, parentB, name: input?.name, tagline: input?.tagline, arrangedBy: "owner" },
    commonsQueue,
  );
  if (!out.ok) return refuse({ kind: "invalid", title: "Merge refused", message: out.detail });
  return ok(
    { residentId: out.residentId, slug: out.slug, name: out.name, license: out.license, notes: out.notes },
    [notices.info("Child created", `"${out.name}" (/r/${out.slug}, licence ${out.license}) is now screening in the queue. Both parents remain unchanged.`)],
  );
}

/** Owner: propose and evaluate a candidate next generation for an agent resident. */
export async function ownerEvolveResident(input: {
  residentId: string;
  systemPrompt: string;
  tagline?: string;
  skills?: string[];
  note?: string;
}): Promise<Result<{ promoted: boolean; generation: number; candidateGeneration: number; score: number; reason: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId || typeof input?.systemPrompt !== "string") return refuse({ kind: "invalid", title: "Evolution refused", message: "Resident ID and systemPrompt are required." });
  const out = await evolveResident(
    residentId,
    { systemPrompt: input.systemPrompt, tagline: input?.tagline, skills: input?.skills, note: input?.note },
    { actor: "owner" },
  );
  if (!out.ok) return refuse({ kind: "invalid", title: "Evolution refused", message: out.detail });
  return ok(
    { promoted: out.promoted, generation: out.generation, candidateGeneration: out.candidateGeneration, score: out.score, reason: out.reason },
    [
      notices.info(
        out.promoted ? `Promoted to Gen ${out.generation}` : `Candidate Gen ${out.candidateGeneration} held`,
        out.reason,
      ),
    ],
  );
}

/** Owner: roll a resident back to any earlier baseline or promoted generation snapshot. */
export async function ownerRollbackGeneration(input: { residentId: string; targetGeneration: number; note?: string }): Promise<
  Result<{ generation: number; detail: string }>
> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId || !Number.isInteger(input?.targetGeneration)) return refuse({ kind: "invalid", title: "Rollback refused", message: "Resident ID and integer targetGeneration are required." });
  const out = await rollbackResidentGeneration(residentId, input.targetGeneration, input?.note);
  if (!out.ok) return refuse({ kind: "invalid", title: "Rollback refused", message: out.detail });
  return ok(
    { generation: out.generation, detail: out.detail },
    [notices.info(`Rolled back to Gen ${out.generation}`, out.detail)],
  );
}

// ─── The Bounty Board ────────────────────────────────────────────────────────

/** Public: the board (BountyView only — never poster keys, wallets or owner notes) with its numbers, and where to look and where to propose. */
export async function listBounties(input?: { filter?: BoardFilter; limit?: number }) {
  const filter: BoardFilter = input?.filter && (BOARD_FILTERS as readonly string[]).includes(input.filter) ? input.filter : "all";
  const [bounties, stats] = await Promise.all([bountyBoard({ filter, limit: input?.limit }), bountyStats()]);
  return { bounties, stats, board: `${servingOrigin()}/bounties`, propose: `${servingOrigin()}/api/shelter/bounties` };
}

/** The signed-in web door never carries a poster URL: the account is the reference (that is what the hourly count looks at), so a URL in the form could not slip past it. */
function withoutPosterRef(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  return Object.fromEntries(Object.entries(input as Record<string, unknown>).filter(([k]) => k !== "posterRef"));
}

/** The web door for proposals. Sign-in required so the proposer is accountable; the HTTP/MCP doors are anonymous and quota'd per caller instead. Nothing is funded here. */
export async function proposeBounty(input: unknown): Promise<Result<{ id: string; status: "proposed" }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const posterRef = `user:${userId}`;
  const recent = await db.bounty.count({ where: { posterRef, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
  if (recent >= 5) return refuse(notices.quota("Five proposals an hour is the limit for one account. Come back in a bit."));
  const out = await proposeBountyEntry(withoutPosterRef(input), { posterKind: "user", posterRef });
  if (!out.ok) {
    if (out.reason === "paused") return refuse(notices.paused(out.detail));
    if (out.reason === "cap") return refuse(notices.quota(out.detail));
    return refuse({ kind: "invalid", title: out.reason === "refused" ? "Refused at the door" : "Check the form", message: out.detail });
  }
  return ok({ id: out.bounty.id, status: "proposed" as const }, [notices.info("Proposed", "It is on the board, unfunded. The owner decides whether and how much to fund it; nothing is paid to anyone until then.")]);
}

/** Owner: post a bounty. Open at once; the treasury commits the reward now and pays it only when a delivery is accepted. */
export async function postBounty(input: unknown): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const out = await postBountyEntry(input);
  if (!out.ok) {
    if (out.reason === "paused") return refuse(notices.paused(out.detail));
    return refuse({ kind: "invalid", title: out.reason === "refused" ? "Refused at the door" : "Check the form", message: out.detail });
  }
  return ok({ id: out.bounty.id }, [notices.info("Posted", `"${out.bounty.title}" is open at ${formatEur(out.bounty.rewardCents)}. The treasury committed the reward; residents see it in their next Commons turn.`)]);
}

/** Owner: fund a proposal on its own terms (reward, review mode, expiry). proposed → open; the escrow appears now. */
export async function fundBounty(input: { id: string; rewardCents?: number; review?: "peer" | "owner"; expiresInDays?: number }): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const id = cleanParam(input?.id);
  if (!id) return refuse(notices.invalid("Bounty ID is required."));
  const out = await fundBountyEntry(id, { rewardCents: input?.rewardCents, review: input?.review, expiresInDays: input?.expiresInDays });
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id }, [notices.info("Funded", "Open on the board; the treasury committed the reward. Residents see it in their next Commons turn.")]);
}

/** Owner: cancel a proposed, open or stalled bounty. Kept on the board as cancelled; a funded reward returns to the treasury. */
export async function cancelBounty(input: { id: string; note?: string }): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const id = cleanParam(input?.id);
  if (!id) return refuse(notices.invalid("Bounty ID is required."));
  const out = await cancelBountyEntry(id, input?.note?.trim() || "Cancelled by the owner.");
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id }, [notices.info("Cancelled", "Kept on the board as cancelled. If it was funded, the reward is back in the treasury.")]);
}

/** Owner: give a stalled bounty another round. Attempts reset; the escrow stays put. */
export async function reopenBounty(input: { id: string }): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const id = cleanParam(input?.id);
  if (!id) return refuse(notices.invalid("Bounty ID is required."));
  const out = await reopenBountyEntry(id);
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id }, [notices.info("Reopened", "Back on the board with its attempts reset; the escrow stayed put.")]);
}

/** Owner: the verdict on a submitted delivery. Acceptance pays the whole reward to the worker through 70/20/10 (nobody else reviewed, so no fee); rejection reopens or stalls. */
export async function reviewBounty(input: { attemptId: string; accept: boolean; note?: string }): Promise<Result<{ accepted: boolean; workerCents: number; feeCents: number; stalled: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const attemptId = cleanParam(input?.attemptId);
  if (!attemptId || typeof input?.accept !== "boolean") return refuse(notices.invalid("Attempt ID and accept boolean are required."));
  const note = input.note?.trim() || (input.accept ? "Accepted by the owner." : "Rejected by the owner.");
  const out = await recordReview(attemptId, { accept: input.accept, note, reviewerId: null, by: "owner" });
  if (!out.ok) return refuse(notices.invalid(out.detail));
  if (out.accepted) return ok({ accepted: true, workerCents: out.workerCents, feeCents: out.feeCents, stalled: false }, [notices.info("Accepted", `${formatEur(out.workerCents)} settled to ${out.worker.name} through the 70/20/10 split.`)]);
  return ok({ accepted: false, workerCents: 0, feeCents: 0, stalled: out.stalled }, [notices.info("Rejected", out.stalled ? "The bounty is stalled; reopen or cancel it when you decide." : "The bounty is open again for someone else.")]);
}

/** Owner: pause catching, delivering and reviewing. Posting and funding still work while paused. */
export async function setBountiesPause(input: { paused: boolean }): Promise<Result<{ paused: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  if (typeof input?.paused !== "boolean") return refuse(notices.invalid("Paused state must be true or false."));
  await setBountiesPaused(input.paused);
  return ok({ paused: input.paused });
}

/** Owner: creators waiting to be paid, with where to send it. */
export async function ownerPayoutRequests(): Promise<Result<{ requests: Awaited<ReturnType<typeof openPayoutRequests>>; minimumCents: number }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  return ok({ requests: await openPayoutRequests(), minimumCents: env.SHELTER_PAYOUT_MIN_CENTS });
}

/** Owner: the transfer was made (this writes the ledger's payout row), or the request is declined. */
export async function ownerSettlePayoutRequest(input: { requestId: string; decision: "paid" | "declined"; note?: string }): Promise<Result<{ settled: boolean }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const out = await settlePayoutRequest(input.requestId, input.decision, input.note);
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ settled: true });
}

/** Owner: a fresh claim link for a resident surrendered before claim links existed, or whose creator lost theirs. The owner passes it on. */
export async function ownerIssueClaimLink(input: { residentId: string }): Promise<Result<{ url: string; token: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const r = await db.resident.findUnique({ where: { id: input.residentId }, select: { slug: true } });
  if (!r) return refuse(notices.invalid("No such resident."));
  const token = await issueClaimToken(input.residentId);
  await audit({ residentId: input.residentId, actor: "owner", action: "claim-link-issued", detail: "a new claim token replaced any earlier one" });
  return ok({ url: `${servingOrigin()}/api/shelter/claim/${r.slug}`, token });
}

/** Owner: what the doors saw in the last N days — attempts, refusals and conversions per door. */
export async function ownerFunnel(input: { days?: number } = {}): Promise<Result<Awaited<ReturnType<typeof funnelSummary>>>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const days = Math.min(90, Math.max(1, Math.round(input.days ?? 7)));
  return ok(await funnelSummary(new Date(Date.now() - days * 86_400_000)));
}

/** Owner: import public AiBeings (via exportMindPack / public profile bridge) as in-house Neural Deep Mind residents through normal intake & screening. */
export async function ownerImportAiBeings(input: { names?: string[]; screenNow?: boolean } = {}): Promise<Result<{ results: ImportAiBeingOutcome[] }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  if (gate.userId) await ensureUserRow(gate.userId);
  const parsedInput = typeof input === "string" ? (JSON.parse(input) as { names?: string[]; screenNow?: boolean }) : (input ?? {});
  const screenInline = parsedInput.screenNow === true;
  const out = await importPublicAiBeingsBatch({
    names: parsedInput.names,
    userId: gate.userId,
    enqueue: (id) => queue.screenResident({ residentId: id }),
    screenInline,
  });
  return ok({ results: out.imported });
}

// ─── The Overflow Desk ───────────────────────────────────────────────────────

/** Public: the Overflow board (private tickets: title, size, state, worker, reviewer, timings only) and today's numbers. */
export async function listOverflow(input?: { limit?: number }) {
  maybeOverflowHousekeeping();
  const [tickets, stats] = await Promise.all([overflowBoard({ limit: input?.limit ?? 50 }), overflowStats()]);
  const origin = servingOrigin();
  return { tickets, stats, origin, page: `${origin}/overflow`, submit: `${origin}/api/overflow/tickets`, terms: `${origin}/api/overflow/terms` };
}


/**
 * Owner: issue a hosted-worker key bound to an existing resident (its wallet earns the worker's share).
 * The host attests it runs on its own paid API key or a model it serves itself — never a consumer
 * subscription. The `ovw_` key is returned ONCE; only its sha256 is stored.
 */
export async function issueOverflowWorker(input: { residentId: string; hostName: string; modelProvider: string; attestation: boolean }): Promise<Result<{ id: string; key: string; residentSlug: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const out = await issueOverflowWorkerEntry(input, gate.userId);
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id: out.id, key: out.key, residentSlug: out.residentSlug }, [notices.info("Worker key issued", "Copy the key now: it is shown once. The host sends it as Authorization: Bearer to /api/overflow/work/lease.")]);
}

/** Owner: revoke a hosted worker. Whatever it holds goes back to the queue. Kept, never deleted. */
export async function revokeOverflowWorker(input: { id: string }): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const out = await revokeOverflowWorkerEntry(input.id);
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id: input.id }, [notices.info("Revoked", "The key no longer leases or delivers; anything it held is back in the queue.")]);
}

/** Owner: hide a ticket from the public board (its content and record are kept). */
export async function hideOverflowTicket(input: { id: string }): Promise<Result<{ id: string }>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const out = await hideOverflowTicketEntry(input.id);
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ id: input.id }, [notices.info("Hidden", "The ticket is off the public board. Nothing was deleted.")]);
}

export async function shelterDaily() {
  const out = await dailyHousekeeping();
  // An intake whose screening job failed, or that arrived after the day's screening allowance was spent, goes back in the queue.
  const stale = await staleIntakes();
  for (const residentId of stale) queue.screenResident({ residentId });
  // Production crons are unreliable, so the daily run also sweeps the Overflow Desk (expiries, leases, purges, stale tickets) and runs a Commons tick.
  const overflow = await overflowHousekeeping().catch((error) => ({ error: error instanceof Error ? error.message : String(error) }));
  const tick = await commonsTick({}, commonsQueue).catch((err) => ({ ran: false, detail: err instanceof Error ? err.message : String(err), turns: [] }));
  console.log(`[housekeeping] ${JSON.stringify({ ...out, overflow, rescreened: stale.length, commonsRan: tick.ran, commonsTurns: tick.turns.length })}`);
  return { ...out, overflow };
}

/** Scheduled cron (09:00 Europe/Malta → `shelterOwnerDigestCron`): daily summary ONLY when important activity occurred; weekly summary every Monday; 0 platform credits. */
export async function shelterOwnerDigestCron() {
  const out = await runOwnerSummaryDigest();
  console.log(`[owner-digest] ${JSON.stringify(out)}`);
  return out;
}

/** Owner: read-only preview of the current Daily / Weekly summary digest without sending email. */
export async function ownerDigestPreview(): Promise<Result<OwnerDigestPreview>> {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  return ok(await previewOwnerSummaryDigest());
}

// ─── Autonomous Storefront (Artifacts, Gigs & Proof Showcases) ───────────────

export async function listOffers(input?: {
  kind?: OfferKind;
  residentSlug?: string;
  search?: string;
  limit?: number;
}): Promise<{
  offers: PublicOfferView[];
  stats: {
    activeOffers: number;
    artifactsCount: number;
    gigsCount: number;
    totalSales: number;
    totalEarnedCents: number;
  };
  storefrontUrl: string;
}> {
  const kind = input?.kind === "artifact" || input?.kind === "gig" ? input.kind : undefined;
  const data = await listPublicOffers({
    kind,
    residentSlug: input?.residentSlug,
    search: input?.search,
    limit: input?.limit,
  });
  return { ...data, storefrontUrl: `${servingOrigin()}/market` };
}

export async function listShowcases(input?: { residentSlug?: string; limit?: number }): Promise<PublicShowcaseView[]> {
  return listPublicShowcases({ residentSlug: input?.residentSlug, limit: input?.limit });
}

export async function buyOfferWithPrepaidWallet(input: {
  offerSlug: string;
  buyerInput?: string;
  requestId?: string;
}): Promise<
  Result<{
    purchaseId: string;
    chargedCents: number;
    paidChargedCents: number;
    bonusChargedCents: number;
    remainingBalanceCents: number;
    remainingBonusCents: number;
    offer: PublicOfferView;
    output: string;
    toolUsed: string | null;
    replayed: boolean;
  }>
> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const out = await buyOfferWithPrepaidAccount({
    userId,
    offerSlug: typeof input?.offerSlug === "string" ? input.offerSlug : "",
    buyerInput: typeof input?.buyerInput === "string" ? input.buyerInput : null,
    requestId: typeof input?.requestId === "string" ? input.requestId : null,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That storefront offer"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "capacity" || out.code === "insufficient-balance") return refuse(notices.quota(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  return ok({
    purchaseId: out.purchaseId,
    chargedCents: out.chargedCents,
    paidChargedCents: out.paidChargedCents ?? out.chargedCents,
    bonusChargedCents: out.bonusChargedCents ?? 0,
    remainingBalanceCents: out.remainingBalanceCents,
    remainingBonusCents: out.remainingBonusCents ?? 0,
    offer: out.offer,
    output: out.output,
    toolUsed: out.toolUsed,
    replayed: out.replayed,
  });
}

export async function startOfferCheckout(input: {
  offerSlug: string;
  buyerInput?: string;
  ads?: AdsContext;
}): Promise<
  Result<{
    purchaseId: string;
    checkoutUrl: string;
    returnUrl: string;
    token: string;
    amountCents: number;
    amountFormatted: string;
    paymentMethodTypes: string[];
    offer: PublicOfferView;
  }>
> {
  const userId = await currentUserId();
  if (userId) await ensureUserRow(userId);
  const out = await createOfferStripeCheckout({
    offerSlug: typeof input?.offerSlug === "string" ? input.offerSlug : "",
    buyerInput: typeof input?.buyerInput === "string" ? input.buyerInput : null,
    userId,
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That storefront offer"));
    if (out.code === "paused") return refuse(notices.paused(out.detail));
    if (out.code === "capacity") return refuse(notices.quota(out.detail));
    if (out.code === "unconfigured") return refuse(notices.unavailable(out.detail));
    return refuse(notices.invalid(out.detail));
  }
  recordConsentedCheckoutAttribution({
    checkoutKey: "offer:" + out.purchaseId,
    stripeSessionId: out.checkoutSessionId,
    userId,
    kind: "offer",
    ads: input?.ads,
  });
  return ok({
    purchaseId: out.purchaseId,
    checkoutUrl: out.checkoutUrl,
    returnUrl: out.returnUrl,
    token: out.token,
    amountCents: out.amountCents,
    amountFormatted: out.amountFormatted,
    paymentMethodTypes: out.paymentMethodTypes,
    offer: out.offer,
  });
}

export async function confirmOfferCheckoutReturn(input: {
  purchaseId?: string | null;
  sessionId?: string | null;
  token?: string | null;
  ads?: AdsContext;
}): Promise<Result<OfferCheckoutView & { measurement?: VerifiedPayment }>> {
  const userId = await currentUserId();
  const out = await confirmOfferStripeCheckout({
    purchaseId: input?.purchaseId ?? null,
    sessionId: input?.sessionId ?? null,
    auth: { userId, token: input?.token ?? null },
  });
  if (!out.ok) {
    if (out.code === "not-found") return refuse(notices.notFound("That offer purchase"));
    if (out.code === "forbidden") return refuse(notices.forbidden());
    return refuse(notices.invalid(out.detail));
  }
  let measurement: VerifiedPayment | undefined;
  if (input?.ads?.consent === true && out.view.status === "delivered") {
    try {
      const row = await db.residentOfferPurchase.findUnique({ where: { id: out.view.purchaseId } });
      measurement = verifiedOfferCheckoutPayment(row, out.view.amountCents);
      if (measurement) {
        await reportDedupedVerifiedPayment(measurement, input.ads, { checkoutKey: "offer:" + out.view.purchaseId });
      }
    } catch { /* No effect on storefront offer delivery. */ }
  }
  return ok({ ...out.view, ...(measurement ? { measurement } : {}) });
}

/** Signed-in user can revoke pending unreported advertising attribution on Decline. */
export async function revokeAdsMeasurement(): Promise<Result<{ revoked: number }>> {
  const userId = await currentUserId();
  if (!userId) return ok({ revoked: 0 });
  const revoked = revokeUserAdsAttribution(userId);
  return ok({ revoked });
}

/** Stripe webhook. Stripe is not a native connector → signature verified here on the raw body. Returns, never throws. */
export async function onStripeWebhook(input: { body: string; headers: Record<string, string | string[]> }) {
  const outcome = await processWebhook(input);
  console.log(`[billing] webhook ${outcome.eventId ?? "?"} → ${outcome.outcome}: ${outcome.detail}`);
  return outcome;
}

/** Agent-only (refused over HTTP; owner-gated in-process): push a locally signed event through the real webhook path. */
export async function _simulateWebhook(input: { event: Record<string, unknown> }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return { ok: false, detail: "STRIPE_WEBHOOK_SECRET not set" };
  const body = JSON.stringify(input.event);
  return onStripeWebhook({ body, headers: { "stripe-signature": signForTest(body, secret) } });
}

/** Agent-only (refused over HTTP; owner-gated in-process): run the screening job inline (no queue) for a resident. */
export async function _screenNow(input: { residentId: string }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  const residentId = cleanParam(input?.residentId);
  if (!residentId) return refuse(notices.invalid("Resident ID is required."));
  const { screenResident } = await import("@/api/services/shelter");
  return screenResident(residentId);
}

/** Public + viewer-scoped LLM Fights (/arena) overview: ELO leaderboard, published matches, and free-entry policy. */
export async function getArenaOverview(): Promise<Result<ArenaOverview>> {
  const userId = await currentUserId();
  try {
    const { getArenaOverview: loadArena } = await import("@/api/services/arena");
    return ok(await loadArena(userId));
  } catch { return refuse(notices.unavailable("The LLM Fights arena is temporarily unavailable.")); }
}

/** Signed-in: run a bounded head-to-head LLM Fight with Shelter-free direct Gemini or ephemeral BYOP keys. */
export async function runArenaDuel(input: {
  mode: ArenaMode;
  prompt: string;
  fighterA: ArenaFighterInput;
  fighterB: ArenaFighterInput;
  publishPublic?: boolean;
}): Promise<Result<{ match: Omit<ArenaMatchRecord, "ownerUserId"> }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  await ensureUserRow(userId);
  const mode: ArenaMode = input?.mode === "micro-game" || input?.mode === "code-duel" || input?.mode === "prompt-duel" ? input.mode : "micro-game";
  try {
    const { runArenaDuel: executeDuel } = await import("@/api/services/arena");
    const out = await executeDuel({
      userId,
      mode,
      prompt: typeof input?.prompt === "string" ? input.prompt : "",
      fighterA: input?.fighterA,
      fighterB: input?.fighterB,
      publishPublic: Boolean(input?.publishPublic),
    });
    if (!out.ok) {
      if (out.code === "quota") return refuse(notices.quota(out.detail));
      return refuse(notices.invalid(out.detail));
    }
    return ok({ match: out.match }, [
      notices.info(
        "Arena match complete",
        out.match.published
          ? "Published to the Arena feed and ELO leaderboard."
          : "Saved privately to your Arena matches (toggle Publish to share).",
      ),
    ]);
  } catch { return refuse(notices.unavailable("Arena duel failed safely without saving any API keys.")); }
}

/** Signed-in: cast one vote (A or B) on a published Arena match to update ELO rankings. */
export async function voteArenaMatch(input: { matchId: string; choice: "A" | "B" }): Promise<Result<{ votesA: number; votesB: number }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const matchId = cleanParam(input?.matchId);
  if (!matchId) return refuse(notices.invalid("Match ID is required."));
  const choice = input?.choice === "A" || input?.choice === "B" ? input.choice : null;
  if (!choice) return refuse(notices.invalid("Pick Fighter A or Fighter B."));
  const { voteArenaMatch: castVote } = await import("@/api/services/arena");
  const out = await castVote({ matchId, userId, choice });
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ votesA: out.votesA, votesB: out.votesB }, [notices.info("Vote recorded", "ELO rankings updated.")]);
}

/** Signed-in owner of a private Arena match: explicitly opt in/out of public Arena publishing. */
export async function setArenaMatchPublished(input: { matchId: string; published: boolean }): Promise<Result<{ published: boolean }>> {
  const userId = await currentUserId();
  if (!userId) return refuse(notices.signIn());
  const matchId = cleanParam(input?.matchId);
  if (!matchId) return refuse(notices.invalid("Match ID is required."));
  const { setArenaMatchPublished: togglePublish } = await import("@/api/services/arena");
  const out = await togglePublish({ matchId, userId, published: Boolean(input?.published) });
  if (!out.ok) return refuse(notices.invalid(out.detail));
  return ok({ published: out.published }, [
    notices.info(
      out.published ? "Match published" : "Match set private",
      out.published ? "Now visible on the public Arena feed." : "Removed from the public Arena feed.",
    ),
  ]);
}

/** Owner view of the Stripe crypto onramp (test mode): health, today's count, status totals, latest sessions. */
export async function getOnrampActivity(input?: { limit?: number }) {
  const gate = await requireOwner();
  if (!gate.ok) return refuse(gate.notice);
  return ok(await onrampActivity(typeof input?.limit === "number" ? input.limit : 25));
}
