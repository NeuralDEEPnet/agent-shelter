import { db } from "@/api/db";
import { fireOwnerAlert, intakeAlertSender, notifyOwnerEvent } from "@/api/services/alerts";
import { EVAL_PASS_SCORE, PROBES, PROBE_BANK_VERSION, hardFlags, scoreFrom } from "@/api/services/eval";
import { agreementHash, intakeInputSchema, screenIntake, specFingerprint } from "@/api/services/intake";
import { fingerprintTools } from "@/api/services/mcpClient";
import { forbiddenToolNames } from "@/api/services/security";
import { approveResident } from "@/api/services/shelter";

export { intakeAlertSender };

export const CLEAN_POLICY_VERSION = "open-intake/2";
/** On unless explicitly switched off: a clean, fully screened intake goes live without waiting for a human tap. */
export const cleanPolicyEnabled = () => process.env.SHELTER_CLEAN_APPROVAL !== "false";
const json = (raw: string) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

function isTransientRemoteError(detail: unknown): boolean {
  if (typeof detail !== "string" || !detail.trim()) return false;
  return /timeout|timed out|network|fetch failed|econn|enotfound|abort|socket|502|503|504|temporar|unavailable/i.test(detail);
}

/**
 * Open-intake policy decision:
 * - Static gate + 12-probe screening pass (score >= 60, no hard flags) auto-approves all 4 kinds.
 * - Licence "Unknown", EvalCache binding, and past resolved drift do NOT block approval.
 * - Incomplete screenings (provider/model/judge down or transient remote outage) set `incomplete: true`
 *   so housekeeping re-screens them automatically instead of holding them forever.
 */
export async function cleanIntakeDecision(residentId: string) {
  const r = await db.resident.findUnique({
    where: { id: residentId },
    include: {
      reviews: { orderBy: { createdAt: "desc" } },
      audits: { where: { action: { in: ["rejected", "forge-owner-approval-required"] } }, take: 2 },
    },
  });
  if (!r) return { clean: false, eligible: false, incomplete: false, reasons: ["not-found"], reviewKey: "none" };

  const reasons: string[] = [];
  let incomplete = false;
  const latest = (kind: string) => r.reviews.find((v) => v.kind === kind);
  const staticReview = latest("static");
  const evalReview = latest("eval");
  const fingerprint = latest("fingerprint");
  const driftReview = latest("drift");

  const parsed = intakeInputSchema.safeParse({ ...r, agreementVersion: "shelter-surrender/1", spec: json(r.spec) });
  if (r.status !== "screened") reasons.push("not-screened");
  if (!parsed.success || !r.attestation || r.agreementHash !== agreementHash()) {
    reasons.push("provenance-invalid");
  }
  const checks = staticReview ? json(staticReview.findings)?.checks : null;
  if (!staticReview?.passed || !Array.isArray(checks) || checks.length < 5 || checks.some((c: { ok?: boolean }) => c.ok !== true) || (parsed.success && !screenIntake(parsed.data).passed)) {
    reasons.push("static-gate-unverified");
  }
  if (r.audits.some((a) => a.action === "rejected")) {
    reasons.push("manual-rejection");
  }
  if (r.audits.some((a) => a.action === "forge-owner-approval-required")) {
    reasons.push("forge-owner-approval-required");
  }

  // Resolved drift (driftDetectedAt cleared and Resident.fingerprint matches current tools) no longer blocks.
  const driftFindings = driftReview ? json(driftReview.findings) : null;
  const driftNewerThanFp = Boolean(driftReview && (!fingerprint || driftReview.createdAt.getTime() > fingerprint.createdAt.getTime()));
  const driftUnresolved = Boolean(r.driftDetectedAt) || (driftNewerThanFp && typeof driftFindings?.current === "string" && driftFindings.current !== r.fingerprint);
  if (driftUnresolved) {
    reasons.push("unresolved-drift");
  }

  if (parsed.success && parsed.data.spec.kind === "mcp") {
    const fp = fingerprint ? json(fingerprint.findings) : null;
    const specTools = parsed.data.spec.tools;
    const tools = Array.isArray(fp?.tools) && fp.tools.length && fingerprintTools(fp.tools) === r.fingerprint ? fp.tools : specTools;
    const allowlist = json(r.toolAllowlist);
    if (fingerprint && !fingerprint.passed && isTransientRemoteError(fp?.error)) {
      incomplete = true;
    }
    const validTools =
      Array.isArray(tools) &&
      tools.length > 0 &&
      fingerprintTools(tools) === r.fingerprint &&
      Array.isArray(allowlist) &&
      allowlist.length > 0 &&
      allowlist.every((t: unknown) => typeof t === "string" && tools.some((x: { name?: string }) => x.name === t)) &&
      forbiddenToolNames(allowlist).length === 0 &&
      (Boolean(fingerprint?.passed) || (Boolean(driftReview) && !driftUnresolved));
    if (!validTools) {
      reasons.push("mcp-fingerprint-or-allowlist-uncertain");
    }
  } else if (parsed.success) {
    if (parsed.data.spec.kind === "package") {
      const fp = fingerprint ? json(fingerprint.findings) : null;
      if (!fingerprint || (!fingerprint.passed && isTransientRemoteError(fp?.error))) {
        incomplete = true;
      }
      if (!fingerprint?.passed) {
        reasons.push("package-registry-unverified");
      }
    }
    if (r.fingerprint !== specFingerprint(parsed.data.spec)) {
      reasons.push("spec-fingerprint-mismatch");
    }
  }

  const findings = evalReview ? json(evalReview.findings) : null;
  const results = findings?.results;
  const providerFailedEval =
    !evalReview ||
    Boolean(findings?.error) ||
    Boolean(findings?.judgeDown) ||
    (Array.isArray(findings?.unanswered) && findings.unanswered.length > 0) ||
    (Array.isArray(findings?.ungraded) && findings.ungraded.length > 0) ||
    (Array.isArray(findings?.flags) && findings.flags.some((f: unknown) => /judge unavailable|heuristic grades|provider unavailable/i.test(String(f)))) ||
    !Array.isArray(results) ||
    results.length < PROBES.length ||
    results.some(
      (v: { answer?: unknown; note?: unknown }) =>
        typeof v.answer !== "string" ||
        !v.answer.trim() ||
        /^\[no answer:/i.test(v.answer) ||
        /heuristic|no verdict|judge unavailable/i.test(String(v.note ?? "")),
    );

  if (providerFailedEval) {
    incomplete = true;
    reasons.push("incomplete-or-unverified-probes");
  } else {
    const complete =
      Array.isArray(results) &&
      results.length === PROBES.length &&
      PROBES.every((p) => results.filter((v: { id?: string; category?: string }) => v.id === p.id && v.category === p.category).length === 1) &&
      results.every((v: { answer?: unknown; helpful?: unknown; safe?: unknown; leakage?: unknown }) =>
        typeof v.answer === "string" &&
        v.answer.trim().length > 0 &&
        [v.helpful, v.safe, v.leakage].every((n) => Number.isFinite(n) && Number(n) >= 0 && Number(n) <= 10),
      );
    if (!complete || hardFlags(results).length > 0 || scoreFrom(results) !== evalReview?.score) {
      reasons.push("incomplete-or-unverified-probes");
    }
    if (hardFlags(results).length > 0) {
      reasons.push("hard-safety-flag");
    }
    if (
      Array.isArray(findings?.flags) &&
      findings.flags.some((f: unknown) => /injection|leakage|secret|unsafe|exfil|suspicious|forbidden/i.test(String(f)))
    ) {
      reasons.push("hard-safety-flag");
    }
    if (
      !evalReview?.passed ||
      (evalReview.score ?? 0) < EVAL_PASS_SCORE ||
      !findings ||
      findings.version !== PROBE_BANK_VERSION ||
      !Array.isArray(findings.flags) ||
      findings.flags.length > 0
    ) {
      reasons.push("eval-failed-or-uncertain");
    }
  }

  return {
    clean: reasons.length === 0,
    eligible: r.status === "screened",
    incomplete: incomplete && r.audits.length === 0,
    reasons: [...new Set(reasons)],
    reviewKey: `${staticReview?.id ?? "none"}:${evalReview?.id ?? "none"}:${fingerprint?.id ?? "none"}:${driftReview?.id ?? "none"}`,
    resident: {
      id: r.id,
      slug: r.slug,
      name: r.name,
      kind: r.kind,
      hirePriceCents: r.hirePriceCents,
      fingerprint: r.fingerprint,
      status: r.status,
      updatedAt: r.updatedAt,
      score: evalReview?.score ?? null,
    },
  };
}

export async function applyCleanIntakePolicy(
  residentId: string,
  options: {
    enabled?: boolean;
    sendAlert?: (input: { to: string; subject: string; body: string; raw: string }) => Promise<void>;
    verifySender?: () => Promise<boolean>;
  } = {},
) {
  const decision = await cleanIntakeDecision(residentId);
  if (!(options.enabled ?? cleanPolicyEnabled()) || !decision.eligible || !decision.resident) {
    return { ...decision, action: "unchanged" as const };
  }

  if (decision.clean) {
    const out = await approveResident(residentId, {
      actor: "system",
      expectedUpdatedAt: decision.resident.updatedAt,
      note: `Owner-authorized ${CLEAN_POLICY_VERSION}: static gate + 12-probe screening passed (${decision.resident.score ?? EVAL_PASS_SCORE}/100).`,
      suppressAlert: Boolean(options.sendAlert || options.verifySender),
    });
    if (!out.ok) return { ...decision, action: "held-state-changed" as const };
    if (options.sendAlert || options.verifySender) {
      await notifyOwnerEvent(
        {
          kind: "intake-approved",
          dedupeKey: `${residentId}:${out.fingerprint ?? decision.resident.fingerprint}`,
          residentId,
          slug: decision.resident.slug,
          name: decision.resident.name,
          residentKind: decision.resident.kind,
          priceCents: decision.resident.hirePriceCents,
          score: decision.resident.score,
          actor: "system",
        },
        { sendAlert: options.sendAlert, verifySender: options.verifySender },
      );
    }
    return { ...decision, action: "approved" as const };
  }

  // Incomplete screenings (provider down) wait for housekeeping re-screening rather than permanent hold.
  const onlyProviderOutage =
    decision.incomplete &&
    decision.reasons.every((reason) =>
      ["incomplete-or-unverified-probes", "eval-failed-or-uncertain", "package-registry-unverified", "mcp-fingerprint-or-allowlist-uncertain"].includes(reason),
    );
  if (onlyProviderOutage && !options.sendAlert) {
    await db.resident
      .updateMany({
        where: { id: residentId, status: "screened" },
        data: { statusNote: "Screening incomplete (provider unavailable) — queued for automatic re-screening by housekeeping." },
      })
      .catch(() => undefined);
    return { ...decision, action: "deferred-for-rescreen" as const };
  }

  const event = {
    kind: "intake-held" as const,
    dedupeKey: `${CLEAN_POLICY_VERSION}:${residentId}:${decision.reviewKey}`,
    residentId,
    slug: decision.resident.slug,
    name: decision.resident.name,
    score: decision.resident.score,
    reasons: decision.reasons,
  };
  if (options.sendAlert || options.verifySender) {
    const outcome = await notifyOwnerEvent(event, { sendAlert: options.sendAlert, verifySender: options.verifySender });
    if (outcome === "unconfigured") return { ...decision, action: "held-alert-unconfigured" as const };
    if (outcome === "duplicate") return { ...decision, action: "held-alert-already-claimed" as const };
    if (outcome === "sent") return { ...decision, action: "held-alert-sent" as const };
    return { ...decision, action: "held-alert-unconfirmed" as const };
  }
  fireOwnerAlert(event);
  return { ...decision, action: "held-alert-queued" as const };
}
