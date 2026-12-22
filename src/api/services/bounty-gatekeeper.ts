import { createHash } from "node:crypto";
import { isBlockedHoneypotRepo, listExternalCashQueue, parseGitHubTaskUrl, requiresProposalBeforePr } from "./bounty-harvester";
import { taskPolicy } from "./task-policy";

/**
 * Independent Autonomous Bounty Gatekeeper (Self-Thinking Economy Rail).
 *
 * Separates building/drafting from approval:
 * - Enforces owner Master Pause Switch (persisted in SQLite AuditEvent).
 * - Enforces hard daily external submission cap (1/day initially, scales only after verified merges).
 * - Rejects honeypots, stale/changed/closed sources, missing executable test proof,
 *   secret-shaped strings, unsafe/cryptanalytic scope, AI-slop placeholders, and
 *   direct-PR attempts on proposal-first repos (such as Expensify/App).
 * - Never books advertised outside payouts as collected Shelter revenue.
 */

export type GatekeeperPipelineState =
  | "advertised"
  | "drafted"
  | "gate-passed"
  | "gate-rejected"
  | "submitted"
  | "merged"
  | "collected";

export type SubmissionChannel = "pull-request" | "proposal-comment";

export type GatekeeperCheck = {
  id: string;
  ok: boolean;
  detail: string;
};

export type GatekeeperDecision = {
  id: string;
  bountyId: string;
  sourceUrl: string;
  title: string;
  verdict: "gate-passed" | "gate-rejected";
  pipelineState: GatekeeperPipelineState;
  channel: SubmissionChannel;
  checks: GatekeeperCheck[];
  reasons: string[];
  reviewedAt: string;
  sourceSnapshotHash: string;
  advertisedRewardLabel: string;
  externalRevenueCollectedCents: 0;
};

export type GatekeeperControl = {
  paused: boolean;
  reason: string | null;
  updatedAt: string | null;
};

export type GatekeeperStatus = {
  control: GatekeeperControl;
  dailyCap: number;
  submittedToday: number;
  /** Distinct bounties the gate cleared today. No code records a manual submission yet, so these count toward the cap. */
  clearedToday: number;
  remainingToday: number;
  verifiedMerges: number;
  totalAudits: number;
  passedCount: number;
  rejectedCount: number;
  recentDecisions: GatekeeperDecision[];
};

export type GatekeeperAuditInput = {
  bountyId: string;
  title: string;
  sourceUrl: string;
  sourceOpen: boolean;
  sourceChanged: boolean;
  sourceFresh: boolean;
  sourceSnapshotHash: string;
  rewardLabel: string;
  submissionPack: string | null;
  verification: string[];
  /** The cash queue's own readiness: an accepted draft with recorded executable evidence that matches a fresh, unchanged source. */
  ready: boolean;
  channel?: SubmissionChannel;
  hasCompetingPr?: boolean;
  requiresUnacceptedCla?: boolean;
};

export type GatekeeperStore = {
  getControl(): Promise<GatekeeperControl>;
  setControl(control: GatekeeperControl): Promise<void>;
  listDecisions(limit: number): Promise<GatekeeperDecision[]>;
  saveDecision(decision: GatekeeperDecision): Promise<void>;
  countSubmittedOnDay(utcDay: string): Promise<number>;
  countVerifiedMerges(): Promise<number>;
};

const CONTROL_ACTION = "bounty-gatekeeper-control";
const DECISION_ACTION = "bounty-gatekeeper-decision";
const SUBMITTED_ACTION = "bounty-gatekeeper-submitted";
const MERGED_ACTION = "bounty-gatekeeper-merged";

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "GitHub classic PAT", re: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub fine-grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "Stripe live key", re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: "Google AI Studio token", re: /\bAQ\.[A-Za-z0-9_-]{20,}\b/ },
  { name: "Adaptive PAT", re: /\badp_live_[A-Za-z0-9_-]{16,}\b/ },
  { name: "Shelter wallet token", re: /\bas_live_[A-Za-z0-9_-]{16,}\b/ },
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const SLOP_PATTERNS = [
  /\bTODO:\s*implement\b/i,
  /\bplaceholder\s+(?:fix|implementation|patch)\b/i,
  /\b(?:did not|could not|unable to)\s+run\s+(?:any\s+)?tests?\b/i,
  /\bunverified\s+fix\b/i,
];

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Hard cap starts at 1 external submission/day; scales cautiously only after verified merges. */
export function dailyCapForMerges(verifiedMerges: number): number {
  if (!Number.isFinite(verifiedMerges) || verifiedMerges < 1) return 1;
  if (verifiedMerges >= 5) return 3;
  if (verifiedMerges >= 2) return 2;
  return 1;
}

/** Distinct bounties (other than `except`) that passed the gate on this UTC day. */
function clearedOnDay(decisions: GatekeeperDecision[], day: string, except?: string): number {
  return new Set(decisions.filter((d) => d.verdict === "gate-passed" && d.reviewedAt.slice(0, 10) === day && d.bountyId !== except).map((d) => d.bountyId)).size;
}

/** A Shelter acceptance note says a reviewer liked the draft; it is not executable proof. */
function isAcceptanceNote(line: string): boolean {
  return /^Shelter (?:owner|peer) accepted:/i.test(line.trim());
}

export function scanForLeakedSecrets(text: string): string[] {
  const hits: string[] = [];
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(text)) hits.push(p.name);
  }
  return hits;
}

export async function defaultGatekeeperStore(): Promise<GatekeeperStore> {
  const { db } = await import("@/api/db");
  return {
    async getControl() {
      const row = await db.auditEvent.findFirst({
        where: { action: CONTROL_ACTION },
        orderBy: { createdAt: "desc" },
        select: { detail: true, createdAt: true },
      });
      if (!row?.detail) return { paused: false, reason: null, updatedAt: null };
      try {
        const parsed = JSON.parse(row.detail) as Partial<GatekeeperControl>;
        return {
          paused: Boolean(parsed.paused),
          reason: typeof parsed.reason === "string" ? parsed.reason : null,
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : row.createdAt.toISOString(),
        };
      } catch {
        return { paused: false, reason: null, updatedAt: row.createdAt.toISOString() };
      }
    },
    async setControl(control) {
      await db.auditEvent.create({
        data: {
          actor: "owner",
          action: CONTROL_ACTION,
          detail: JSON.stringify(control),
        },
      });
    },
    async listDecisions(limit) {
      const rows = await db.auditEvent.findMany({
        where: { action: DECISION_ACTION },
        orderBy: { createdAt: "desc" },
        take: Math.max(1, Math.min(100, limit)),
        select: { detail: true },
      });
      const out: GatekeeperDecision[] = [];
      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.detail ?? "") as Partial<GatekeeperDecision>;
          if (parsed && typeof parsed.bountyId === "string" && (parsed.verdict === "gate-passed" || parsed.verdict === "gate-rejected")) {
            out.push(parsed as GatekeeperDecision);
          }
        } catch {
          // Ignore malformed legacy rows
        }
      }
      return out;
    },
    async saveDecision(decision) {
      await db.auditEvent.create({
        data: {
          actor: "system",
          action: DECISION_ACTION,
          detail: JSON.stringify(decision),
        },
      });
    },
    async countSubmittedOnDay(utcDay) {
      const start = new Date(`${utcDay}T00:00:00.000Z`);
      const end = new Date(start.getTime() + 86_400_000);
      return db.auditEvent.count({
        where: {
          action: SUBMITTED_ACTION,
          createdAt: { gte: start, lt: end },
        },
      });
    },
    async countVerifiedMerges() {
      return db.auditEvent.count({
        where: { action: MERGED_ACTION },
      });
    },
  };
}

export async function getBountyGatekeeperStatus(
  opts: { store?: GatekeeperStore; now?: () => Date; limit?: number } = {},
): Promise<GatekeeperStatus> {
  const store = opts.store ?? (await defaultGatekeeperStore());
  const now = (opts.now ?? (() => new Date()))();
  const [control, verifiedMerges, submittedToday, decisions] = await Promise.all([
    store.getControl(),
    store.countVerifiedMerges(),
    store.countSubmittedOnDay(utcDayKey(now)),
    store.listDecisions(opts.limit ?? 20),
  ]);
  const dailyCap = dailyCapForMerges(verifiedMerges);
  const clearedToday = clearedOnDay(await store.listDecisions(100), utcDayKey(now));
  return {
    control,
    dailyCap,
    submittedToday,
    clearedToday,
    remainingToday: Math.max(0, dailyCap - Math.max(submittedToday, clearedToday)),
    verifiedMerges,
    totalAudits: decisions.length,
    passedCount: decisions.filter((d) => d.verdict === "gate-passed").length,
    rejectedCount: decisions.filter((d) => d.verdict === "gate-rejected").length,
    recentDecisions: decisions,
  };
}

export async function setBountyGatekeeperPaused(
  paused: boolean,
  reason: string | null = null,
  opts: { store?: GatekeeperStore; now?: () => Date } = {},
): Promise<GatekeeperControl> {
  const store = opts.store ?? (await defaultGatekeeperStore());
  const control: GatekeeperControl = {
    paused: Boolean(paused),
    reason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 240) : null,
    updatedAt: (opts.now ?? (() => new Date()))().toISOString(),
  };
  await store.setControl(control);
  return control;
}

/**
 * Independent adversarial pre-submission audit.
 * Evaluates every hard rail before any external submission is eligible.
 */
export async function runGatekeeperAudit(
  input: GatekeeperAuditInput,
  opts: { store?: GatekeeperStore; now?: () => Date } = {},
): Promise<GatekeeperDecision> {
  const store = opts.store ?? (await defaultGatekeeperStore());
  const now = (opts.now ?? (() => new Date()))();
  const [control, verifiedMerges, submittedToday, decisions] = await Promise.all([
    store.getControl(),
    store.countVerifiedMerges(),
    store.countSubmittedOnDay(utcDayKey(now)),
    store.listDecisions(100),
  ]);
  const dailyCap = dailyCapForMerges(verifiedMerges);
  // Submissions are posted by hand and not recorded yet, so other bounties cleared today count too.
  const usedToday = Math.max(submittedToday, clearedOnDay(decisions, utcDayKey(now), input.bountyId));
  const parsedUrl = parseGitHubTaskUrl(input.sourceUrl);
  const proposalFirst = parsedUrl ? requiresProposalBeforePr(parsedUrl.owner, parsedUrl.repo) : false;
  const channel: SubmissionChannel = input.channel ?? (proposalFirst ? "proposal-comment" : "pull-request");
  const pack = (input.submissionPack ?? "").trim();
  const checks: GatekeeperCheck[] = [];

  // 1. Master Pause Switch
  checks.push({
    id: "master-pause",
    ok: !control.paused,
    detail: control.paused
      ? `Gatekeeper is paused by owner${control.reason ? ` (${control.reason})` : ""}.`
      : "Master Pause Switch is active (not paused).",
  });

  // 2. Daily submission cap
  checks.push({
    id: "daily-cap",
    ok: usedToday < dailyCap,
    detail:
      usedToday < dailyCap
        ? `Within bounded daily cap (${usedToday}/${dailyCap} cleared or submitted today).`
        : `Daily external submission cap reached (${usedToday}/${dailyCap} cleared or submitted today).`,
  });

  // 3. Valid public GitHub target & honeypot check
  const blocked = parsedUrl ? isBlockedHoneypotRepo(parsedUrl.owner, parsedUrl.repo) : true;
  checks.push({
    id: "repo-hygiene",
    ok: Boolean(parsedUrl) && !blocked,
    detail: !parsedUrl
      ? "Invalid or non-public GitHub task URL."
      : blocked
        ? `Blocked AI-agent honeypot or disqualified repository (${parsedUrl.owner}/${parsedUrl.repo}).`
        : `Verified public repository (${parsedUrl.owner}/${parsedUrl.repo}).`,
  });

  // 4. Fresh, open, unchanged source
  checks.push({
    id: "source-freshness",
    ok: input.sourceOpen && input.sourceFresh && !input.sourceChanged,
    detail: !input.sourceOpen
      ? "External source is closed or merged."
      : input.sourceChanged
        ? "External source changed since drafting — re-verification required."
        : !input.sourceFresh
          ? "Source snapshot is older than 24h — refresh required."
          : "Source is open, fresh (<24h), and unchanged since drafting.",
  });

  // 5. Repo workflow constraint (no unsolicited PR on proposal-first repos)
  const violatesProposalRule = proposalFirst && channel === "pull-request";
  checks.push({
    id: "workflow-rules",
    ok: !violatesProposalRule && !input.hasCompetingPr && !input.requiresUnacceptedCla,
    detail: violatesProposalRule
      ? "Repository forbids unsolicited PRs before assignment — must use proposal-comment channel first."
      : input.hasCompetingPr
        ? "An active competing PR already addresses this issue."
        : input.requiresUnacceptedCla
          ? "Repository requires an unaccepted CLA/legal agreement before submission."
          : proposalFirst
            ? "Complies with proposal-first repository rules (proposal-comment channel)."
            : "Complies with repository workflow and CLA constraints.",
  });

  // 6. Task policy gate (exclude cryptanalysis/exploit research)
  const policy = taskPolicy(`${input.title}\n${pack}`);
  checks.push({
    id: "task-policy",
    ok: policy.ok,
    detail: policy.ok ? "Passes Shelter safety and task-policy gate." : policy.reason,
  });

  // 7. Zero secrets / credentials
  const leaked = scanForLeakedSecrets(pack);
  checks.push({
    id: "zero-secrets",
    ok: leaked.length === 0,
    detail: leaked.length === 0 ? "Zero secret or token patterns detected." : `Blocked secret pattern(s): ${leaked.join(", ")}.`,
  });

  // 8. The cash queue must itself mark the draft ready
  checks.push({
    id: "owner-review-ready",
    ok: input.ready === true,
    detail: input.ready === true
      ? "The cash queue marks this draft ready: accepted, with recorded evidence for this source."
      : "The cash queue does not mark this draft ready (no accepted draft with recorded executable evidence for this source).",
  });

  // 9. Real test/compute evidence & anti-slop check. A reviewer's acceptance note is not evidence.
  const hasRealEvidence = input.verification.some((v) => v.trim().length > 10 && !/no executable verification/i.test(v) && !isAcceptanceNote(v));
  const slopHit = SLOP_PATTERNS.find((re) => re.test(pack));
  checks.push({
    id: "executable-proof",
    ok: pack.length >= 120 && hasRealEvidence && !slopHit,
    detail:
      pack.length < 120
        ? "Submission pack is missing or too thin to ship."
        : !hasRealEvidence
          ? "Missing real executable test or compute verification proof."
          : slopHit
            ? "Rejected placeholder/unverified wording in submission pack."
            : `Verified executable proof recorded (${input.verification.length} evidence item(s)).`,
  });

  const failed = checks.filter((c) => !c.ok);
  const verdict = failed.length === 0 ? "gate-passed" : "gate-rejected";
  const decision: GatekeeperDecision = {
    id: `gk_${createHash("sha256").update(`${input.bountyId}:${input.sourceSnapshotHash}:${now.toISOString()}`).digest("hex").slice(0, 16)}`,
    bountyId: input.bountyId,
    sourceUrl: input.sourceUrl,
    title: input.title,
    verdict,
    pipelineState: verdict,
    channel,
    checks,
    reasons: failed.map((f) => f.detail),
    reviewedAt: now.toISOString(),
    sourceSnapshotHash: input.sourceSnapshotHash,
    advertisedRewardLabel: input.rewardLabel,
    externalRevenueCollectedCents: 0,
  };
  await store.saveDecision(decision);
  return decision;
}

/** Audit a queued external cash bounty directly by its Shelter bountyId. */
export async function auditQueuedExternalBounty(
  bountyId: string,
  opts: { channel?: SubmissionChannel; store?: GatekeeperStore; now?: () => Date } = {},
): Promise<{ ok: true; decision: GatekeeperDecision } | { ok: false; detail: string }> {
  const queue = await listExternalCashQueue();
  const item = queue.find((x) => x.bountyId === bountyId);
  if (!item) return { ok: false, detail: "That bounty is not in the external cash review queue." };
  const fresh = Date.now() - new Date(item.sourceFetchedAt).getTime() < 24 * 3_600_000;
  const decision = await runGatekeeperAudit(
    {
      bountyId: item.bountyId,
      title: item.title,
      sourceUrl: item.sourceUrl,
      sourceOpen: item.status !== "external-source-closed",
      sourceChanged: item.sourceChanged,
      sourceFresh: fresh,
      sourceSnapshotHash: item.sourceSnapshotHash,
      rewardLabel: item.rewardLabel,
      submissionPack: item.submissionPack,
      verification: item.verification,
      ready: item.ready,
      channel: opts.channel,
    },
    opts,
  );
  return { ok: true, decision };
}
