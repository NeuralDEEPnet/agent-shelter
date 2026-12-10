/**
 * @neuraldeep/model-router — pick an OpenRouter model from the *job*, not from
 * whoever last hardcoded a string.
 *
 * Two phases:
 *   do    — cheap / mid models actually produce the artifact
 *   think — Opus / Astra / Fable write a plan, then stop
 *
 * Source-only package. In dev `tsx` runs it; in production the api bundle
 * inlines it via `ssr.noExternal: ["@neuraldeep/model-router"]`.
 */

export {
  APP_JOBS,
  JOB_KINDS,
  PLAN_KINDS,
  PLAN_ONLY_MODELS,
  POLICY,
} from "./policy.ts";
export type { JobKind, PolicyEntry, UsdPerM } from "./policy.ts";

export { classifyJob, needsPlan } from "./classify.ts";
export type { ClassifyHint } from "./classify.ts";

import { PLAN_KINDS, PLAN_ONLY_MODELS, POLICY, type JobKind, type PolicyEntry } from "./policy.ts";

export type Phase = "think" | "do";

export type Route = PolicyEntry & {
  /** Primary + fallbacks, in try order. */
  chain: readonly string[];
  phase: Phase;
  /** `"env"` when an `AIBEING_MODEL_*` override replaced the primary, else `"default"`. */
  source: "env" | "default";
};

/**
 * Optional per-kind environment override of the primary model (documented in
 * .env.example). Only execution (`do`) routes honour it, and never with a
 * plan-only model, so an override can not smuggle Opus/Fable/Astra into the
 * chat or eval path. The default primary stays in the chain as a fallback, so
 * an override never removes the safety net.
 */
const ENV_OVERRIDES: Partial<Record<JobKind, string>> = {
  chat: "AIBEING_MODEL_CHAT",
  eval: "AIBEING_MODEL_EVAL",
};

/** A model slug is a single token: no whitespace, no control characters. */
function cleanOverride(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value || /\s/.test(value)) return null;
  return value;
}

export function isPlanKind(kind: JobKind): boolean {
  return (PLAN_KINDS as readonly string[]).includes(kind);
}

/**
 * Resolves a route. Reads the environment on every call (pass `opts.env` in
 * tests); callers that want a stable id cache the result, as the app does.
 */
export function route(
  kind: JobKind,
  opts?: { phase?: Phase; env?: Readonly<Record<string, string | undefined>> },
): Route {
  const phase = opts?.phase ?? (isPlanKind(kind) ? "think" : "do");
  const resolved: JobKind = phase === "think" && !isPlanKind(kind) ? "plan" : kind;
  const entry = POLICY[resolved];
  if (!entry) {
    throw new Error(`model-router: unknown job kind "${String(kind)}"`);
  }
  const envVar = phase === "do" ? ENV_OVERRIDES[resolved] : undefined;
  const env = opts?.env ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const override = envVar ? cleanOverride(env[envVar]) : null;
  if (!override || isPlanOnlyModel(override)) {
    return { ...entry, chain: [entry.model, ...entry.fallbacks], phase, source: "default" };
  }
  const fallbacks = [entry.model, ...entry.fallbacks].filter((id, i, all) => id !== override && all.indexOf(id) === i);
  return { ...entry, model: override, fallbacks, chain: [override, ...fallbacks], phase, source: "env" };
}

/** Primary + fallbacks. SketchMonkey-style `for (const model of chain)`. */
export function routeChain(kind: JobKind, opts?: { phase?: Phase }): readonly string[] {
  return route(kind, opts).chain;
}

export function isPlanOnlyModel(id: string): boolean {
  const needle = id.trim().toLowerCase();
  return PLAN_ONLY_MODELS.some((name) => needle === name || needle.endsWith(name));
}

/** Execution paths must not call a plan-only model. Planning paths must. */
export function assertModelForPhase(id: string, phase: Phase): string {
  const planOnly = isPlanOnlyModel(id);
  if (phase === "do" && planOnly) {
    throw new Error(`model-router: "${id}" is plan-only (think). Use route(kind) for execution.`);
  }
  if (phase === "think" && !planOnly) {
    throw new Error(`model-router: "${id}" is not a planning model. Use route("plan") or phase: "think".`);
  }
  return id;
}
