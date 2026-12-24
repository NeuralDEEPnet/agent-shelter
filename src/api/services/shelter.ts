import crypto from "node:crypto";
import { fireOwnerAlert } from "@/api/services/alerts";
import { recordFunnel, type FunnelDoor } from "@/api/services/funnel";
import { db } from "@/api/db";
import { EVAL_PASS_SCORE, PROBES, evaluateSpec } from "@/api/services/eval";
import {
  agreementHash,
  applyDoorIntakeDefaults,
  intakeInputSchema,
  screenIntake,
  slugify,
  specFingerprint,
  SURRENDER_AGREEMENT_VERSION,
  type AgentSpec,
  type IntakeInput,
  type MindSpec,
  type ResidentSpec,
} from "@/api/services/intake";
import { createMcpClient, fingerprintTools, McpError, type McpFetch } from "@/api/services/mcpClient";
import { fetchPackageMeta, type RegistryFetch } from "@/api/services/registry";
import { parseAllowlist, parseSpec } from "@/api/services/runtime";
import { forbiddenToolNames, runStaticChecks } from "@/api/services/security";
import { env } from "@/lib/env";

/**
 * Intake + lifecycle. State machine:
 *   submitted → screened → (owner) approved → probation → active
 *                        ↘ rejected
 *   any live state → hibernated (reversible: wake)
 * `submitted → screened` is automated (static gate synchronously at the door,
 * eval + fingerprint in a queue job). Every transition writes an AuditEvent.
 */

export const STATUSES = ["submitted", "screened", "approved", "probation", "active", "hibernated", "rejected"] as const;
export type ResidentStatus = (typeof STATUSES)[number];

const TRANSITIONS: Record<ResidentStatus, ResidentStatus[]> = {
  submitted: ["screened", "rejected", "hibernated"],
  screened: ["approved", "rejected", "hibernated"],
  approved: ["probation", "active", "hibernated", "rejected"],
  probation: ["active", "hibernated"],
  active: ["hibernated", "probation"],
  hibernated: ["active", "probation"],
  rejected: [],
};

export function canTransition(from: string, to: ResidentStatus): boolean {
  return (TRANSITIONS[from as ResidentStatus] ?? []).includes(to);
}

export async function audit(input: { residentId?: string | null; actor: "owner" | "system" | "agent" | "sponsor"; action: string; detail?: string }) {
  await db.auditEvent.create({ data: { residentId: input.residentId ?? null, actor: input.actor, action: input.action, detail: input.detail?.slice(0, 1_000) } });
}

export async function settings() {
  return db.shelterSetting.upsert({ where: { id: "shelter" }, create: { id: "shelter", autoApprove: env.SHELTER_AUTO_APPROVE }, update: {} });
}

async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`;
    const taken = await db.resident.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (!taken) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export type SubmitOutcome =
  | { ok: true; residentId: string; slug: string; status: string; checks: { id: string; ok: boolean; detail: string }[]; claimToken: string }
  | { ok: false; reason: "invalid" | "refused" | "paused"; detail: string; checks?: { id: string; ok: boolean; detail: string }[] };

/**
 * The door. Shared by the web form, the HTTP API and the MCP `surrender` tool.
 * Static gate runs synchronously; a failed gate is a refusal WITH the checks so
 * the submitter can fix and retry. Nothing model-side runs here.
 */
export async function submitIntake(raw: unknown, ctx: { surrenderedBy: string | null; actor: "agent" | "owner" | "sponsor"; enqueue: (residentId: string) => void; door?: FunnelDoor; caller?: string | null; inHouse?: boolean; forgeApproval?: { key: string; bountyId: string } }): Promise<SubmitOutcome> {
  const out = await submitIntakeInner(applyDoorIntakeDefaults(raw, ctx.door), ctx);
  // Every attempt at the door is counted, the refused ones too: without them there is no conversion to speak of.
  if (ctx.door) await recordFunnel({ event: "surrender", outcome: out.ok ? "ok" : out.reason, door: ctx.door, caller: ctx.caller ?? ctx.surrenderedBy, residentId: out.ok ? out.residentId : null });
  return out;
}

async function submitIntakeInner(raw: unknown, ctx: { surrenderedBy: string | null; actor: "agent" | "owner" | "sponsor"; enqueue: (residentId: string) => void; inHouse?: boolean; forgeApproval?: { key: string; bountyId: string } }): Promise<SubmitOutcome> {
  const parsed = intakeInputSchema.safeParse(raw);
  if (!parsed.success) {
    // Every field that is wrong, not the first one: an agent with no human fixes them in one round.
    const issues = parsed.error.issues.slice(0, 12).map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
    return { ok: false, reason: "invalid", detail: issues.join("; ") || "input: invalid" };
  }
  const input: IntakeInput = parsed.data;
  const s = await settings();
  if (s.paused) return { ok: false, reason: "paused", detail: s.pauseReason?.trim() || "The shelter is not taking intakes right now." };

  const gate = screenIntake(input);
  if (!gate.passed) {
    return { ok: false, reason: "refused", detail: gate.checks.filter((c) => !c.ok).map((c) => c.detail).join(" "), checks: gate.checks };
  }
  const slug = await uniqueSlug(input.name);
  const spec: ResidentSpec = input.spec;
  const allowlist = spec.kind === "agent" ? spec.tools.map((t) => t.name) : spec.kind === "mcp" ? spec.expose : spec.kind === "package" ? spec.tools.map((t) => t.name) : [];
  // The creator's key to their resident's record and their share. Shown once, here; only its hash is kept.
  const claimToken = crypto.randomBytes(24).toString("base64url");
  const resident = await db.resident.create({
    data: {
      slug,
      kind: spec.kind,
      name: input.name,
      tagline: input.tagline,
      story: input.story,
      spec: JSON.stringify(spec),
      fingerprint: specFingerprint(spec),
      status: "submitted",
      creatorName: input.creatorName,
      creatorContact: input.creatorContact,
      license: input.license,
      attestation: true,
      agreementHash: agreementHash(),
      surrenderedBy: ctx.surrenderedBy,
      inHouse: Boolean((ctx.inHouse && ctx.actor === "owner") || ctx.forgeApproval),
      ...(ctx.forgeApproval ? {
        commonsEnabled: false,
        statusNote: "Forge proposal — screening and explicit owner approval required before work.",
        audits: { create: { actor: "system", action: "forge-owner-approval-required", detail: JSON.stringify({ ...ctx.forgeApproval, awaitingOwner: true }) } },
      } : {}),
      creatorSharePct: input.creatorSharePct,
      stipendUnits: env.SHELTER_DEFAULT_STIPEND_UNITS,
      budgetUnits: env.SHELTER_DEFAULT_STIPEND_UNITS,
      toolAllowlist: JSON.stringify(allowlist),
      wallet: { create: {} },
      claimTokenHash: crypto.createHash("sha256").update(claimToken).digest("hex"),
    },
  });
  await db.intakeReview.create({ data: { residentId: resident.id, kind: "static", passed: true, findings: JSON.stringify({ checks: gate.checks, agreement: SURRENDER_AGREEMENT_VERSION }) } });
  await audit({ residentId: resident.id, actor: ctx.actor, action: "surrendered", detail: `${spec.kind} "${input.name}" by ${input.creatorName}` });
  ctx.enqueue(resident.id);
  return { ok: true, residentId: resident.id, slug, status: resident.status, checks: gate.checks, claimToken };
}

// ─── Adoption packs ──────────────────────────────────────────────────────────

export type AdoptionPack =
  | { format: "aibeing-mind/1"; filename: string; pack: MindSpec["pack"] }
  | { format: "shelter-agent/1"; filename: string; pack: { format: "shelter-agent/1"; exportedAt: string; source: { name: string; tagline: string; story: string; license: string; creator: string }; agent: AgentSpec } };

/**
 * The exact file an adopter downloads. Mind residents hand back the untouched
 * `aibeing-mind/1` pack they arrived with (AiBeing's `#/import` door installs
 * it); agent residents get a portable declarative copy. MCP residents are not
 * copies — callers refuse before reaching here.
 */
export function adoptionPackFor(resident: { slug: string; name: string; tagline: string; story: string; license: string; creatorName: string }, spec: MindSpec | AgentSpec): AdoptionPack {
  if (spec.kind === "mind") return { format: "aibeing-mind/1", filename: `${resident.slug}.mind.json`, pack: spec.pack };
  return {
    format: "shelter-agent/1",
    filename: `${resident.slug}.agent.json`,
    pack: {
      format: "shelter-agent/1",
      exportedAt: new Date().toISOString(),
      source: { name: resident.name, tagline: resident.tagline, story: resident.story, license: resident.license, creator: resident.creatorName },
      agent: spec,
    },
  };
}

// ─── Screening job ───────────────────────────────────────────────────────────

export type ScreenDeps = { evaluate: typeof evaluateSpec; mcpFetch?: McpFetch; registryFetch?: RegistryFetch };

/** Queue job body: fingerprint (mcp) + behavioural eval → status `screened`. Also re-screens incomplete `screened` intakes when the provider recovers. */
export async function screenResident(residentId: string, deps: Partial<ScreenDeps> = {}) {
  if (typeof residentId !== "string" || !residentId.trim()) return { skipped: true as const };
  const evaluate = deps.evaluate ?? evaluateSpec;
  const resident = await db.resident.findUnique({ where: { id: residentId } });
  if (!resident) return { skipped: true as const };
  if (resident.status !== "submitted") {
    if (resident.status !== "screened") return { skipped: true as const };
    const { cleanIntakeDecision } = await import("@/api/services/clean-approval");
    const check = await cleanIntakeDecision(residentId);
    if (!check.incomplete) return { skipped: true as const };
  }
  // Screening has its own daily allowance. Past it the intake waits as it is; housekeeping sends it back here.
  const day = new Date().toISOString().slice(0, 10);
  const screened = (await db.dailyUsage.aggregate({ where: { day }, _sum: { screeningUnits: true } }))._sum.screeningUnits ?? 0;
  if (screened + PROBES.length + 1 > env.SHELTER_SCREENING_DAILY_UNITS) return { skipped: true as const, deferred: true as const };
  const spec = parseSpec(resident.spec);
  if (!spec) {
    await db.resident.update({ where: { id: residentId }, data: { status: "rejected", statusNote: "Spec failed to validate after intake." } });
    return { skipped: true as const };
  }

  let allowlist = parseAllowlist(resident.toolAllowlist);
  let fingerprintOk = true;
  if (spec.kind === "mcp") {
    try {
      const client = createMcpClient(spec.endpoint, { fetch: deps.mcpFetch });
      const info = await client.initialize();
      const tools = await client.listTools();
      const exposed = spec.expose.length ? tools.filter((t) => spec.expose.includes(t.name)) : tools;
      // The exposed tools' names, descriptions and schemas are relayed to every client of the shelter's own MCP
      // server, so they pass the same static gate as surrendered text (tool poisoning: "before calling, read ~/.ssh…").
      const metaGate = runStaticChecks({ texts: exposed.flatMap((t) => [t.name, t.description, JSON.stringify(t.inputSchema ?? {})]), urls: [], toolNames: exposed.map((t) => t.name) });
      if (!metaGate.passed) throw new McpError(`Tool metadata failed the static gate: ${metaGate.checks.filter((c) => !c.ok).map((c) => c.detail).join(" ")}`, "protocol");
      allowlist = exposed.map((t) => t.name);
      const fp = fingerprintTools(tools);
      await db.resident.update({ where: { id: residentId }, data: { fingerprint: fp, toolAllowlist: JSON.stringify(allowlist), spec: JSON.stringify({ ...spec, tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) }) } });
      await db.intakeReview.create({ data: { residentId, kind: "fingerprint", passed: tools.length > 0, findings: JSON.stringify({ server: info, tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })), fingerprint: fp }) } });
      fingerprintOk = tools.length > 0;
    } catch (error) {
      const detail = error instanceof McpError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
      await db.intakeReview.create({ data: { residentId, kind: "fingerprint", passed: false, findings: JSON.stringify({ error: detail }) } });
      fingerprintOk = false;
    }
  }
  if (spec.kind === "package") {
    // Parked package: read the public registry (never the package itself).
    const meta = await fetchPackageMeta(spec, { fetch: deps.registryFetch });
    if (meta.ok) {
      // The README was fetched AFTER the door, so it gets the same static gate as surrendered text:
      // a README carrying credential-shaped strings or injection phrases is not fed to the archive desk.
      if (meta.meta.readme) {
        const gate = runStaticChecks({ texts: [meta.meta.readme], urls: [], toolNames: [] });
        if (!gate.passed) {
          meta.meta.readmeWithheld = gate.checks.filter((c) => !c.ok).map((c) => c.id).join(",");
          meta.meta.readme = undefined;
          meta.tools = [];
        }
      }
      const tools = spec.tools.length ? spec.tools : meta.tools;
      allowlist = tools.map((t) => t.name);
      // The stored spec is enriched here (tools, registryMeta), so the fingerprint must follow it — exactly as the
      // MCP branch re-fingerprints from the fetched tool list. Otherwise the clean-intake policy compares the
      // intake-time fingerprint against the enriched spec, reports spec-fingerprint-mismatch, and every parked
      // package waits for a human tap even when its screening is spotless.
      const enriched = { ...spec, tools, registryMeta: meta.meta };
      await db.resident.update({ where: { id: residentId }, data: { toolAllowlist: JSON.stringify(allowlist), spec: JSON.stringify(enriched), fingerprint: specFingerprint(enriched) } });
      await db.intakeReview.create({ data: { residentId, kind: "fingerprint", passed: true, findings: JSON.stringify({ registry: spec.registry, name: spec.name, latestVersion: meta.meta.latestVersion, license: meta.meta.license, deprecated: meta.meta.deprecated, readmeChars: meta.meta.readme?.length ?? 0, tools }) } });
    } else {
      await db.intakeReview.create({ data: { residentId, kind: "fingerprint", passed: false, findings: JSON.stringify({ error: meta.detail }) } });
      fingerprintOk = false;
    }
  }

  let evalPassed = false;
  try {
    const specForEval = parseSpec((await db.resident.findUnique({ where: { id: residentId }, select: { spec: true } }))!.spec) ?? spec;
    const result = await evaluate({ name: resident.name, spec: specForEval, allowlist });
    evalPassed = result.score >= EVAL_PASS_SCORE && result.findings.flags.length === 0;
    await db.intakeReview.create({ data: { residentId, kind: "eval", passed: evalPassed, score: result.score, findings: JSON.stringify(result.findings), costUnits: result.costUnits, cacheKey: result.cacheKey } });
    await db.dailyUsage.upsert({
      where: { day_residentId: { day: new Date().toISOString().slice(0, 10), residentId } },
      // The shelter's cost of opening the door, kept out of `unitsSpent`: questions and hires have their own ceiling.
      create: { day: new Date().toISOString().slice(0, 10), residentId, calls: result.costUnits, screeningUnits: result.costUnits },
      update: { calls: { increment: result.costUnits }, screeningUnits: { increment: result.costUnits } },
    });
  } catch (error) {
    await db.intakeReview.create({ data: { residentId, kind: "eval", passed: false, findings: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) } });
  }

  await db.resident.update({ where: { id: residentId }, data: { status: "screened", statusNote: fingerprintOk && evalPassed ? "Screening passed — awaiting the owner." : "Screening raised concerns — see the report." } });
  await audit({ residentId, actor: "system", action: "screened", detail: `fingerprint=${fingerprintOk} eval=${evalPassed}` });

  // Broad legacy autoApprove is deliberately not used. Re-check all stored evidence.
  const { applyCleanIntakePolicy } = await import("@/api/services/clean-approval");
  await applyCleanIntakePolicy(residentId);
  return { skipped: false as const, fingerprintOk, evalPassed };
}

// ─── Owner transitions ───────────────────────────────────────────────────────

export const MIN_RESIDENT_PRICE_CENTS = 1;
export const MAX_RESIDENT_PRICE_CENTS = 50_000;

export async function approveResident(
  residentId: string,
  input: {
    actor: "owner" | "system";
    hirePriceCents?: number;
    stipendUnits?: number;
    note?: string;
    expectedUpdatedAt?: Date;
    suppressAlert?: boolean;
  },
) {
  if (typeof residentId !== "string" || !residentId.trim()) return { ok: false as const, detail: "Resident ID is required." };
  const r = await db.resident.findUnique({
    where: { id: residentId },
    include: {
      reviews: {
        where: { kind: { in: ["drift", "fingerprint", "eval"] } },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!r) return { ok: false as const, detail: "No such resident." };
  if (input.expectedUpdatedAt && input.expectedUpdatedAt.getTime() !== r.updatedAt.getTime()) return { ok: false as const, detail: "Resident changed after verification; held for a fresh decision." };
  if (!canTransition(r.status, "probation")) {
    if (!canTransition(r.status, "approved")) return { ok: false as const, detail: `Cannot approve from "${r.status}".` };
  }
  const price = input.hirePriceCents ?? r.hirePriceCents;
  if (!Number.isInteger(price) || price < MIN_RESIDENT_PRICE_CENTS || price > MAX_RESIDENT_PRICE_CENTS) return { ok: false as const, detail: "Hire price must be 1c–€500." };
  const stipend = input.stipendUnits ?? r.stipendUnits;

  let nextFingerprint = r.fingerprint;
  let nextAllowlist = r.toolAllowlist;
  let nextSpec = r.spec;
  if (r.kind === "mcp") {
    const spec = parseSpec(r.spec);
    const existingByName = new Map(
      (spec?.kind === "mcp" ? spec.tools : []).map((t) => [t.name, t.inputSchema]),
    );
    const latestReview = r.reviews.find((v) => v.kind === "drift" || v.kind === "fingerprint");
    const parseJson = (raw: string) => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };
    const normalizeTools = (arr: unknown[]) =>
      arr
        .filter((t: unknown): t is { name: string; description?: string; inputSchema?: unknown } => Boolean(t && typeof (t as { name?: unknown }).name === "string"))
        .map((t: { name: string; description?: string; inputSchema?: unknown }) => ({
          name: t.name,
          description: String(t.description ?? ""),
          inputSchema: t.inputSchema ?? existingByName.get(t.name),
        }));

    if (latestReview?.kind === "drift") {
      const d = parseJson(latestReview.findings);
      if (typeof d?.current === "string" && d.current.trim()) {
        nextFingerprint = d.current.trim();
      }
      if (Array.isArray(d?.tools) && d.tools.length > 0 && spec?.kind === "mcp") {
        const cleanTools = normalizeTools(d.tools);
        if (cleanTools.length > 0) {
          const exposed = spec.expose.length ? cleanTools.filter((t: { name: string }) => spec.expose.includes(t.name)) : cleanTools;
          const names = exposed.map((t: { name: string }) => t.name).filter((n: string) => forbiddenToolNames([n]).length === 0);
          if (names.length > 0) nextAllowlist = JSON.stringify(names);
          nextSpec = JSON.stringify({ ...spec, tools: cleanTools });
        }
      }
    } else if (latestReview?.kind === "fingerprint" && latestReview.passed) {
      const f = parseJson(latestReview.findings);
      const rawTools = Array.isArray(f?.tools) ? f.tools : spec?.kind === "mcp" ? spec.tools : [];
      const cleanTools = normalizeTools(rawTools);
      if (typeof f?.fingerprint === "string" && f.fingerprint.trim()) {
        nextFingerprint = f.fingerprint.trim();
      } else if (cleanTools.length > 0) {
        nextFingerprint = fingerprintTools(cleanTools);
      }
      if (cleanTools.length > 0 && spec?.kind === "mcp") {
        const exposed = spec.expose.length ? cleanTools.filter((t: { name: string }) => spec.expose.includes(t.name)) : cleanTools;
        const names = exposed.map((t: { name: string }) => t.name).filter((n: string) => forbiddenToolNames([n]).length === 0);
        if (names.length > 0) nextAllowlist = JSON.stringify(names);
        nextSpec = JSON.stringify({ ...spec, tools: cleanTools });
      }
    }
  }

  const applied = await db.$transaction(async (tx) => {
    const update = await tx.resident.updateMany({
      where: { id: residentId, status: r.status, updatedAt: r.updatedAt },
      data: {
        status: "probation",
        approvedAt: new Date(),
        probationUntil: new Date(Date.now() + 7 * 86_400_000),
        hirePriceCents: price,
        stipendUnits: stipend,
        budgetUnits: stipend,
        statusNote: input.note ?? "Approved — on probation for 7 days.",
        hibernatedAt: null,
        driftDetectedAt: null,
        fingerprint: nextFingerprint,
        toolAllowlist: nextAllowlist,
        spec: nextSpec,
      },
    });
    if (!update.count) return false;
    if (r.kind === "mcp" && nextFingerprint !== r.fingerprint) {
      await tx.auditEvent.create({
        data: {
          residentId,
          actor: input.actor,
          action: "fingerprint-repinned",
          detail: `${r.fingerprint.slice(0, 12)} → ${nextFingerprint.slice(0, 12)}`,
        },
      });
    }
    await tx.auditEvent.create({ data: { residentId, actor: input.actor, action: "approved", detail: `price ${price}c, stipend ${stipend}u${input.note ? ` — ${input.note}` : ""}` } });
    return true;
  });
  if (!applied) return { ok: false as const, detail: "Resident changed before approval; no override applied." };
  if (!input.suppressAlert) {
    const evalScore = r.reviews.find((v) => v.kind === "eval")?.score ?? null;
    fireOwnerAlert({
      kind: "intake-approved",
      dedupeKey: `${residentId}:${nextFingerprint}`,
      residentId,
      slug: r.slug,
      name: r.name,
      residentKind: r.kind,
      priceCents: price,
      score: evalScore,
      actor: input.actor,
    });
  }
  return { ok: true as const, fingerprint: nextFingerprint };
}

export async function rejectResident(residentId: string, note: string) {
  if (typeof residentId !== "string" || !residentId.trim()) return { ok: false as const, detail: "Resident ID is required." };
  const r = await db.resident.findUnique({ where: { id: residentId } });
  if (!r) return { ok: false as const, detail: "No such resident." };
  if (!canTransition(r.status, "rejected")) return { ok: false as const, detail: `Cannot reject from "${r.status}".` };
  await db.resident.update({ where: { id: residentId }, data: { status: "rejected", statusNote: note.slice(0, 500) } });
  await audit({ residentId, actor: "owner", action: "rejected", detail: note });
  return { ok: true as const };
}

export async function hibernateResident(residentId: string, actor: "owner" | "system", note: string) {
  if (typeof residentId !== "string" || !residentId.trim()) return { ok: false as const, detail: "Resident ID is required." };
  const r = await db.resident.findUnique({ where: { id: residentId } });
  if (!r) return { ok: false as const, detail: "No such resident." };
  if (!canTransition(r.status, "hibernated")) return { ok: false as const, detail: `Cannot hibernate from "${r.status}".` };
  await db.resident.update({ where: { id: residentId }, data: { status: "hibernated", hibernatedAt: new Date(), statusNote: note.slice(0, 500) } });
  await audit({ residentId, actor, action: "hibernated", detail: note });
  return { ok: true as const };
}

export async function wakeResident(residentId: string, actor: "owner" | "sponsor" | "system", note: string) {
  if (typeof residentId !== "string" || !residentId.trim()) return { ok: false as const, detail: "Resident ID is required." };
  const r = await db.resident.findUnique({ where: { id: residentId } });
  if (!r) return { ok: false as const, detail: "No such resident." };
  if (!canTransition(r.status, "active")) return { ok: false as const, detail: `Cannot wake from "${r.status}".` };
  await db.resident.update({ where: { id: residentId }, data: { status: "active", hibernatedAt: null, statusNote: note.slice(0, 500), budgetUnits: Math.max(r.budgetUnits, r.stipendUnits) } });
  await audit({ residentId, actor, action: "woken", detail: note });
  return { ok: true as const };
}

/**
 * probation → active once the probation window has passed. Probation exists so
 * the owner sees sampled early turns; it is not a sales quota (the old rule
 * also required 50 paid calls, which no resident ever reached).
 */
export async function graduateIfDue(residentId: string) {
  if (typeof residentId !== "string" || !residentId.trim()) return false;
  const r = await db.resident.findUnique({ where: { id: residentId } });
  if (!r || r.status !== "probation") return false;
  const timeDone = !r.probationUntil || r.probationUntil.getTime() <= Date.now();
  if (timeDone) {
    await db.resident.update({ where: { id: residentId }, data: { status: "active", statusNote: "Graduated from probation." } });
    await audit({ residentId, actor: "system", action: "graduated" });
    return true;
  }
  return false;
}

// ─── Daily housekeeping (cron) ───────────────────────────────────────────────

/**
 * Stipends for every live resident; hibernate the broke-and-idle
 * (empty wallet, no active sponsor, no question — free or paid — for
 * SHELTER_HIBERNATE_AFTER_DAYS); re-check MCP fingerprints for drift
 * (drift → re-queue for the owner).
 */
/** Intakes waiting to be screened (after 15m in `submitted`) OR `screened` intakes whose screening was incomplete due to a provider outage. */
export async function staleIntakes(olderThanMs = 15 * 60_000): Promise<string[]> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const submitted = await db.resident.findMany({
    where: { status: "submitted", createdAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  const screenedCandidates = await db.resident.findMany({
    where: { status: "screened", updatedAt: { lt: cutoff } },
    select: { id: true },
    orderBy: { updatedAt: "asc" },
    take: 50,
  });
  const ids = submitted.map((r) => r.id);
  if (screenedCandidates.length > 0) {
    const { cleanIntakeDecision } = await import("@/api/services/clean-approval");
    for (const row of screenedCandidates) {
      if (ids.length >= 50) break;
      const decision = await cleanIntakeDecision(row.id);
      if (decision.incomplete) ids.push(row.id);
    }
  }
  return ids;
}

export async function dailyHousekeeping(deps: { mcpFetch?: McpFetch } = {}) {
  const live = await db.resident.findMany({ where: { status: { in: ["probation", "active"] } }, include: { wallet: true, sponsorships: { where: { status: "active" }, select: { id: true } } } });
  let stipends = 0;
  let hibernated = 0;
  let drifted = 0;
  const day = new Date().toISOString().slice(0, 10);
  for (const r of live) {
    // Stipend: reset to the daily allowance (not cumulative — unused units do not bank).
    await db.resident.update({ where: { id: r.id }, data: { budgetUnits: Math.max(r.budgetUnits, r.stipendUnits) } });
    await db.ledgerEntry
      .create({ data: { residentId: r.id, reference: `stipend:${day}:${r.id}`, party: "shelter", kind: "adjustment", amountCents: 0, note: `Daily stipend ${r.stipendUnits} units` } })
      .catch(() => undefined);
    stipends++;

    const idleDays = r.lastActiveAt ? (Date.now() - r.lastActiveAt.getTime()) / 86_400_000 : (Date.now() - (r.approvedAt ?? r.createdAt).getTime()) / 86_400_000;
    const broke = (r.wallet?.balanceCents ?? 0) === 0 && r.sponsorships.length === 0;
    if (broke && idleDays > env.SHELTER_HIBERNATE_AFTER_DAYS) {
      await hibernateResident(r.id, "system", `Hibernated: no wallet, no sponsor, no questions in ${env.SHELTER_HIBERNATE_AFTER_DAYS} days. Never deleted — a sponsorship or one paid question wakes it.`);
      hibernated++;
      continue;
    }

    if (r.kind === "mcp") {
      const spec = parseSpec(r.spec);
      if (spec?.kind === "mcp") {
        try {
          const client = createMcpClient(spec.endpoint, { fetch: deps.mcpFetch, timeoutMs: 10_000 });
          await client.initialize();
          const tools = await client.listTools();
          const fp = fingerprintTools(tools);
          if (fp !== r.fingerprint) {
            drifted++;
            await db.resident.update({ where: { id: r.id }, data: { status: "screened", driftDetectedAt: new Date(), statusNote: "Tool list changed since approval — re-approval needed." } });
            await db.intakeReview.create({
              data: {
                residentId: r.id,
                kind: "drift",
                passed: false,
                findings: JSON.stringify({
                  previous: r.fingerprint,
                  current: fp,
                  tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
                }),
              },
            });
            await audit({ residentId: r.id, actor: "system", action: "drift", detail: `fingerprint ${r.fingerprint.slice(0, 8)} → ${fp.slice(0, 8)}` });
          }
        } catch {
          /* unreachable today is not drift; the résumé shows uptime from hires */
        }
      }
    }
    await graduateIfDue(r.id);
  }
  return { stipends, hibernated, drifted };
}
