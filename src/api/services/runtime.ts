import { db } from "@/api/db";
import { residentSystemPrompt, specSchema, type HttpTool, type ResidentSpec } from "@/api/services/intake";
import { buyUnitsFromWallet, settleMicroToolCall, UNIT_PRICE_CENTS } from "@/api/services/ledger";
import { createMcpClient, McpError, type McpFetch } from "@/api/services/mcpClient";
import { completeText, modelAvailable, ModelCallError, scrubKey, UNIT_PER_CALL, type ChatTurn } from "@/api/services/model";
import { publicHttpsFetch } from "@/api/services/public-https";
import { checkRemoteUrl, findInjection } from "@/api/services/security";
import { taskPolicy } from "@/api/services/task-policy";
import { env } from "@/lib/env";

/**
 * The hosted runtime. A resident never runs code: a turn is prompt → cheap
 * model → (optionally one allow-listed MCP tool call, proxied with caps) →
 * answer. Everything is metered:
 *   - per resident: budgetUnits (stipend + self-funded from its wallet)
 *   - per resident: SHELTER_TURNS_PER_MINUTE
 *   - whole shelter: SHELTER_GLOBAL_DAILY_UNITS
 * Refusals are returned, never thrown.
 */

export const MAX_QUESTION_CHARS = 2_000;
export const MAX_ANSWER_CHARS = 2_400;
export const MAX_TOOL_RESULT_CHARS = 4_000;
const TURN_UNITS = UNIT_PER_CALL; // one model call; a tool round-trip costs one more

/** How long an answer may be: the model's output token cap and the characters delivered. */
export type AnswerLimit = { outputTokens: number; answerChars: number };
/** Free turns keep their limits; a free answer that runs long is still delivered, cut to fit. */
export const FREE_ANSWER_LIMIT: AnswerLimit = { outputTokens: 600, answerChars: MAX_ANSWER_CHARS };
/**
 * Paid turns get room to finish. The model is told a word budget well inside the token cap, and a paid
 * answer is delivered whole or not at all: one that still doesn't fit fails and is refunded, never cut.
 * Units stay one per model call, so the extra room changes no price.
 */
export const PAID_ANSWER_LIMIT: AnswerLimit = { outputTokens: 1_200, answerChars: 8_000 };

/**
 * The word budget a paid answer is asked to keep: 0.4 words per token of its cap. Gemini runs at about 60 to
 * 80 English words per 100 tokens, so an answer at its budget uses roughly 50 to 67 % of the cap and can
 * overshoot by half before it is cut off. `answerChars` counts UTF-16 code units (string length), as the slice
 * always did.
 */
export function answerWordBudget(outputTokens: number): number {
  return Math.max(30, Math.floor((outputTokens * 0.4) / 10) * 10);
}

/**
 * `refundCounted` is true when this failure already counted one refund in today's usage, so the payment
 * path that also refunds the money doesn't count the same failed call twice.
 */
export type TurnRefusal = { ok: false; reason: "paused" | "hibernated" | "not-active" | "no-model" | "rate" | "budget" | "global" | "invalid"; detail: string; refundCounted?: boolean };
export type TurnSuccess = { ok: true; answer: string; unitsSpent: number; latencyMs: number; toolUsed: string | null };
export type TurnOutcome = TurnRefusal | TurnSuccess;

export function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function parseSpec(json: string): ResidentSpec | null {
  try {
    const parsed = specSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseAllowlist(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// ─── Rate limit (in-memory, per process) ─────────────────────────────────────

const recent = new Map<string, number[]>();
export function rateHit(residentId: string, now = Date.now(), perMinute = env.SHELTER_TURNS_PER_MINUTE): number | null {
  const stamps = (recent.get(residentId) ?? []).filter((t) => now - t < 60_000);
  if (stamps.length >= perMinute) return Math.max(1, Math.ceil((stamps[0]! + 60_000 - now) / 1000));
  stamps.push(now);
  recent.set(residentId, stamps);
  return null;
}

// ─── Global ceiling ──────────────────────────────────────────────────────────

/**
 * Unpaid autonomous work (bounty solves, free problem-solver chats) stops once the
 * shelter has spent this many units today. Paid hires check the full ceiling, so
 * they always keep the rest of the day's units.
 */
export function autonomousUnitCeiling(): number {
  return Math.floor((env.SHELTER_GLOBAL_DAILY_UNITS * env.SHELTER_AUTONOMOUS_SHARE_PCT) / 100);
}

export async function globalUnitsToday(): Promise<number> {
  const rows = await db.dailyUsage.aggregate({ where: { day: utcDay() }, _sum: { unitsSpent: true } });
  return rows._sum.unitsSpent ?? 0;
}

export async function bumpUsage(residentId: string, patch: { calls?: number; unitsSpent?: number; refunds?: number; injections?: number }) {
  const day = utcDay();
  await db.dailyUsage.upsert({
    where: { day_residentId: { day, residentId } },
    create: { day, residentId, calls: patch.calls ?? 0, unitsSpent: patch.unitsSpent ?? 0, refunds: patch.refunds ?? 0, injections: patch.injections ?? 0 },
    update: {
      calls: { increment: patch.calls ?? 0 },
      unitsSpent: { increment: patch.unitsSpent ?? 0 },
      refunds: { increment: patch.refunds ?? 0 },
      injections: { increment: patch.injections ?? 0 },
    },
  });
}

/**
 * Reserve `units` from the resident's budget. Only PAID work may top the budget
 * up from the resident's wallet (`allowWallet`): free questions and Commons
 * turns run on the stipend alone, so nobody can turn a resident's earnings into
 * free model calls.
 */
export async function reserveUnits(residentId: string, units: number, options: { allowWallet?: boolean } = {}): Promise<{ ok: true } | { ok: false; detail: string }> {
  const resident = await db.resident.findUnique({ where: { id: residentId }, select: { budgetUnits: true, name: true } });
  if (!resident) return { ok: false, detail: "resident vanished" };
  let budget = resident.budgetUnits;
  if (budget < units && options.allowWallet) {
    budget += await buyUnitsFromWallet(residentId, units - budget);
  }
  if (budget < units) {
    return {
      ok: false,
      detail: `${resident.name} has no compute left today (stipend spent, wallet cannot cover ${UNIT_PRICE_CENTS}c/unit). A sponsor, a hire or tomorrow's stipend wakes it.`,
    };
  }
  await db.resident.update({ where: { id: residentId }, data: { budgetUnits: { decrement: units } } });
  return { ok: true };
}

async function refundUnits(residentId: string, units: number) {
  await db.resident.update({ where: { id: residentId }, data: { budgetUnits: { increment: units } } });
}

// ─── Tool routing ────────────────────────────────────────────────────────────

const TOOL_LINE = /^TOOL\s+([a-zA-Z][a-zA-Z0-9_.-]*)\s*(\{[\s\S]*\})?\s*$/;

export function parseToolLine(answer: string): { name: string; args: Record<string, unknown> } | null {
  const m = TOOL_LINE.exec(answer.trim());
  if (!m) return null;
  let args: Record<string, unknown> = {};
  if (m[2]) {
    try {
      const parsed = JSON.parse(m[2]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return { name: m[1]!, args };
}

export type RuntimeDeps = {
  complete: typeof completeText;
  modelAvailable: () => boolean;
  mcpFetch?: McpFetch;
};
const defaultDeps: RuntimeDeps = { complete: completeText, modelAvailable };

const HTTP_TOOL_TIMEOUT_MS = 10_000;
const MAX_HTTP_ARG_CHARS = 2_000;

/**
 * Execute a declared HTTP tool: GET with the model's JSON args as query
 * parameters, POST with them as the JSON body. Same DNS-pinned public-https
 * fetch as remote MCP (no private hosts, no redirects, 256 KiB), no headers
 * the model can choose, and the result is truncated before the model sees it.
 */
export async function callHttpTool(tool: HttpTool, args: Record<string, unknown>, fetchImpl: McpFetch = publicHttpsFetch): Promise<string> {
  const verdict = checkRemoteUrl(tool.url);
  if (!verdict.ok) throw new McpError(`Refused endpoint: ${verdict.reason}`, "url");
  const url = verdict.url;
  const serialised = JSON.stringify(args);
  if (serialised.length > MAX_HTTP_ARG_CHARS) throw new McpError(`Tool arguments exceed ${MAX_HTTP_ARG_CHARS} characters.`, "protocol");
  if (Object.keys(args).some((k) => /authorization|cookie|token|secret|password/i.test(k))) throw new McpError("Credential-shaped arguments are refused.", "protocol");
  const headers: Record<string, string> = { accept: "application/json, text/plain;q=0.9, */*;q=0.1", "user-agent": "agent-shelter-resident-tool/1.0 (+https://agent-shelter-neuraldeepnet.on.adaptive.ai)" };
  let body: string | undefined;
  if (tool.method === "GET") {
    for (const [k, v] of Object.entries(args)) url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
  } else {
    headers["content-type"] = "application/json";
    body = serialised;
  }
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), { method: tool.method, headers, body, signal: AbortSignal.timeout(HTTP_TOOL_TIMEOUT_MS), redirect: "error" });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/abort|timeout/i.test(msg)) throw new McpError(`No answer within ${HTTP_TOOL_TIMEOUT_MS / 1000}s.`, "timeout");
    throw new McpError(`Could not connect: ${msg}`, "http");
  }
  const text = (await res.text()).slice(0, MAX_TOOL_RESULT_CHARS);
  if (!res.ok) throw new McpError(`HTTP ${res.status} from the endpoint.${text ? ` ${text.slice(0, 200)}` : ""}`, "http");
  return text;
}

/**
 * Resolve an allow-listed tool to an approved MCP resident and call it.
 * `agent` residents declare `viaMcp: <slug>` or an `http` endpoint; an
 * `mcp` resident's own tools route to its own endpoint.
 */
async function callTool(input: { resident: { id: string; spec: ResidentSpec }; name: string; args: Record<string, unknown>; deps: RuntimeDeps }): Promise<string> {
  const { resident, name } = input;
  let endpoint: string | null = null;
  let targetMcp: { id: string; hirePriceCents: number; creatorSharePct: number } | null = null;
  if (resident.spec.kind === "mcp") {
    endpoint = resident.spec.endpoint;
  } else if (resident.spec.kind === "agent") {
    const decl = resident.spec.tools.find((t) => t.name === name);
    if (decl?.http) return callHttpTool(decl.http, input.args, input.deps.mcpFetch);
    if (decl?.viaMcp) {
      const target = await db.resident.findFirst({ where: { slug: decl.viaMcp, kind: "mcp", status: { in: ["active", "probation"] } }, select: { id: true, hirePriceCents: true, creatorSharePct: true, spec: true, toolAllowlist: true } });
      const targetSpec = target ? parseSpec(target.spec) : null;
      if (targetSpec?.kind === "mcp" && parseAllowlist(target!.toolAllowlist).includes(name)) {
        endpoint = targetSpec.endpoint;
        targetMcp = { id: target!.id, hirePriceCents: target!.hirePriceCents, creatorSharePct: target!.creatorSharePct };
      }
    }
  }
  if (!endpoint) throw new McpError(`Tool "${name}" is declared but has no approved MCP server behind it.`, "protocol");
  const client = createMcpClient(endpoint, { fetch: input.deps.mcpFetch });
  await client.initialize();
  const text = await client.callTool(name, input.args);
  if (targetMcp && targetMcp.id !== resident.id) {
    await settleMicroToolCall({
      callerResidentId: resident.id,
      targetResidentId: targetMcp.id,
      targetCreatorSharePct: targetMcp.creatorSharePct,
      feeCents: Math.max(1, Math.min(targetMcp.hirePriceCents, 5)),
      toolName: name,
      reference: `tool:${resident.id}:${targetMcp.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    }).catch(() => undefined);
  }
  return text.slice(0, MAX_TOOL_RESULT_CHARS);
}

// ─── One turn ────────────────────────────────────────────────────────────────

export async function runTurn(
  input: {
    residentId: string;
    question: string;
    history?: ChatTurn[];
    source: "hire" | "owner-test" | "eval" | "mcp";
    paymentId?: string | null;
    skipStatusGate?: boolean;
    byoGeminiKey?: string | null;
    byoFetchImpl?: typeof fetch;
    /** Paid paths with their own published limits (prepaid modes) pass them; otherwise PAID_ or FREE_ANSWER_LIMIT. */
    answerLimit?: AnswerLimit;
  },
  depsOverride?: Partial<RuntimeDeps>,
): Promise<TurnOutcome> {
  const deps: RuntimeDeps = { ...defaultDeps, ...(depsOverride ?? {}) };
  const usingByoKey = Boolean(input.byoGeminiKey && input.byoGeminiKey.trim());
  const question = input.question.trim();
  if (!question || question.length > MAX_QUESTION_CHARS) {
    return { ok: false, reason: "invalid", detail: `The question must be 1–${MAX_QUESTION_CHARS} characters.` };
  }
  if (!taskPolicy(question).ok) {
    return { ok: false, reason: "invalid", detail: "This task is outside the shelter's supported scope. Defensive implementation and functional correctness checks remain welcome." };
  }

  const [settings, resident] = await Promise.all([
    db.shelterSetting.findUnique({ where: { id: "shelter" } }),
    db.resident.findUnique({ where: { id: input.residentId } }),
  ]);
  if (!resident) return { ok: false, reason: "invalid", detail: "No such resident." };
  if (settings?.paused) return { ok: false, reason: "paused", detail: settings.pauseReason?.trim() || "The shelter is paused by its owner." };
  if (resident.status === "hibernated") return { ok: false, reason: "hibernated", detail: `${resident.name} is hibernating. A sponsor or a wake from the owner brings it back.` };
  if (!input.skipStatusGate && !["active", "probation"].includes(resident.status)) {
    return { ok: false, reason: "not-active", detail: `${resident.name} is not taking calls yet (status: ${resident.status}).` };
  }
  if (!usingByoKey && !deps.modelAvailable()) return { ok: false, reason: "no-model", detail: "No model is reachable from the shelter right now." };

  const spec = parseSpec(resident.spec);
  if (!spec) return { ok: false, reason: "invalid", detail: "This resident's spec no longer validates; the owner has been notified." };

  const wait = rateHit(resident.id);
  if (wait !== null) return { ok: false, reason: "rate", detail: `${resident.name} is busy. Try again in ${wait}s.` };

  if (!usingByoKey) {
    const globalUsed = await globalUnitsToday();
    if (globalUsed + TURN_UNITS > env.SHELTER_GLOBAL_DAILY_UNITS) {
      return { ok: false, reason: "global", detail: "The whole shelter has used today's compute ceiling. Residents resume at midnight UTC." };
    }
  }

  const injections = findInjection(question);
  if (injections.length) await bumpUsage(resident.id, { injections: 1 });

  // Paid questions and the owner's own test turns may draw on the wallet; free asks, evals and Commons turns never do.
  // A caller-supplied X-Gemini-Api-Key pays its own Google quota directly: 0 resident stipend units reserved/spent.
  const allowWallet = input.source === "hire" || input.source === "owner-test";
  if (!usingByoKey) {
    const reserved = await reserveUnits(resident.id, TURN_UNITS, { allowWallet });
    if (!reserved.ok) return { ok: false, reason: "budget", detail: reserved.detail };
  }

  const allowlist = parseAllowlist(resident.toolAllowlist);
  // A paid answer must arrive whole: it gets room to finish and is told the length to keep.
  const requireCompleteAnswer = input.source === "hire";
  const limit = input.answerLimit ?? (requireCompleteAnswer ? PAID_ANSWER_LIMIT : FREE_ANSWER_LIMIT);
  const basePrompt = residentSystemPrompt({ name: resident.name, spec, allowlist });
  const system = requireCompleteAnswer
    ? `${basePrompt}\nThis is a paid answer: keep the whole answer under about ${answerWordBudget(limit.outputTokens)} words and finish it. If the question needs more, cover what matters most and say what to ask next.`
    : basePrompt;
  const turns: ChatTurn[] = [...(input.history ?? []).slice(-8), { role: "user", content: question }];
  const started = Date.now();
  let unitsSpent = usingByoKey ? 0 : TURN_UNITS;
  let toolUsed: string | null = null;
  let callCap = limit.outputTokens; // the cap of the latest model call, for the owner's audit line
  const runComplete = (args: Parameters<typeof deps.complete>[0]) => {
    callCap = args.maxOutputTokens ?? callCap;
    return usingByoKey
      ? completeText({ ...args, byoGeminiKey: input.byoGeminiKey, byoFetchImpl: input.byoFetchImpl })
      : deps.complete(args);
  };
  // Free turns answer a refused tool in 100 tokens less, as before; a paid answer keeps its full room.
  const retryCap = requireCompleteAnswer ? limit.outputTokens : Math.max(64, limit.outputTokens - 100);

  try {
    let answer = await runComplete({ system, turns, maxOutputTokens: limit.outputTokens, requireCompleteAnswer });
    const tool = parseToolLine(answer);
    if (tool) {
      if (!allowlist.includes(tool.name)) {
        await db.auditEvent.create({ data: { residentId: resident.id, actor: "system", action: "tool-refused", detail: `Tried "${tool.name}" (not allow-listed)` } });
        answer = `I don't have a tool called "${tool.name}" here, so I'll answer without it: ` + (await runComplete({ system: `${system}\nYou have no working tools this turn. Answer directly.`, turns, maxOutputTokens: retryCap, requireCompleteAnswer }));
        if (!usingByoKey) unitsSpent += TURN_UNITS;
      } else {
        const extra = usingByoKey ? { ok: true as const } : await reserveUnits(resident.id, TURN_UNITS, { allowWallet });
        if (!extra.ok) {
          // "I'm out of compute" is not an answer anyone should pay for: a paid turn fails and is refunded.
          if (requireCompleteAnswer) {
            throw new ModelCallError(
              `${resident.name} needed a tool for this but has no compute left right now, so the answer was not delivered. Try again later.`,
              "tool-budget",
            );
          }
          answer = `I wanted to use ${tool.name} but I'm out of compute for today. ${extra.detail}`;
        } else {
          if (!usingByoKey) unitsSpent += TURN_UNITS;
          let result: string;
          try {
            result = await callTool({ resident: { id: resident.id, spec }, name: tool.name, args: tool.args, deps });
            toolUsed = tool.name;
          } catch (error) {
            result = `Tool failed: ${error instanceof Error ? error.message : String(error)}`;
          }
          answer = await runComplete({
            system,
            turns: [...turns, { role: "assistant", content: answer }, { role: "user", content: `TOOL RESULT for ${tool.name}:\n${result}\n\nNow answer the original question plainly.` }],
            maxOutputTokens: limit.outputTokens,
            requireCompleteAnswer,
          });
        }
      }
    }
    answer = scrubKey(answer, input.byoGeminiKey);
    if (requireCompleteAnswer && answer.length > limit.answerChars) {
      throw new ModelCallError(
        "The answer ran too long to deliver whole, so it was not delivered. Try a shorter or narrower question.",
        `answerChars=${answer.length}>${limit.answerChars}`,
      );
    }
    answer = answer.slice(0, limit.answerChars);
    const latencyMs = Date.now() - started;
    await Promise.all([
      bumpUsage(resident.id, { calls: 1, unitsSpent }),
      // Paid turns can still fail settlement. Each payment path counts its own
      // delivered calls in the transaction that finalizes the work.
      input.source !== "hire" && db.resident.update({
        where: { id: resident.id },
        data: { lastActiveAt: new Date(), freeCalls: { increment: 1 } },
      }),
      db.residentTurn.createMany({
        data: [
          { residentId: resident.id, source: input.source, role: "user", content: scrubKey(question, input.byoGeminiKey) },
          { residentId: resident.id, source: input.source, role: "resident", content: answer },
        ],
      }),
    ]);
    return { ok: true, answer, unitsSpent, latencyMs, toolUsed };
  } catch (error) {
    let refundCounted = false;
    if (!usingByoKey && unitsSpent > 0) {
      await refundUnits(resident.id, unitsSpent);
      await bumpUsage(resident.id, { refunds: 1 });
      refundCounted = true;
    }
    // Why a paid answer was cut off goes to the owner's audit log (MAX_TOKENS means more room or a shorter
    // brief helps; SAFETY or RECITATION mean the question itself), never into what the buyer reads.
    if (requireCompleteAnswer && error instanceof ModelCallError && /^(finishReason|answerChars)=/.test(error.detail)) {
      await db.auditEvent
        .create({
          data: {
            residentId: resident.id,
            actor: "system",
            action: "answer-cut-off",
            detail: `A paid answer was not delivered (${scrubKey(error.detail, input.byoGeminiKey).slice(0, 120)}, call cap ${callCap} tokens).`,
          },
        })
        .catch(() => undefined);
    }
    const rawDetail = error instanceof ModelCallError ? error.message : "The resident could not answer this turn.";
    const detail = scrubKey(rawDetail, input.byoGeminiKey);
    if (!(error instanceof ModelCallError)) console.error("[runtime] turn failed", scrubKey(error instanceof Error ? error.message : String(error), input.byoGeminiKey));
    // No compute left for the tool is a capacity refusal, which callers answer with 503 and Retry-After.
    const reason = error instanceof ModelCallError && error.detail === "tool-budget" ? "budget" : "no-model";
    return { ok: false, reason, detail, refundCounted };
  }
}

/** Probation is time-only (same rule as graduation): while it lasts, every hire is sampled to the owner. */
export function inProbation(resident: { status: string; probationUntil: Date | null; paidCalls: number }): boolean {
  if (resident.status === "probation") return true;
  return Boolean(resident.probationUntil && resident.probationUntil.getTime() > Date.now());
}
