import crypto from "node:crypto";
import { db } from "@/api/db";
import { env } from "@/lib/env";

export type FunnelDoor = "web" | "http" | "mcp" | "github";

/** A caller as the funnel remembers it: a keyed hash that changes every UTC month, so repeat use can be counted and nobody can be looked up. */
export function callerHash(caller: string | null | undefined): string | null {
  if (!caller) return null;
  return crypto.createHmac("sha256", env.API_KEY).update(`${new Date().toISOString().slice(0, 7)}:${caller}`).digest("hex").slice(0, 24);
}

/** Write one funnel step. Best-effort by design: measuring a door must never be the reason it fails. */
export async function recordFunnel(step: { event: "surrender" | "ask" | "hire" | "guide_ask"; outcome: string; door: FunnelDoor; caller?: string | null; residentId?: string | null }): Promise<void> {
  await db.funnelEvent
    .create({ data: { event: step.event, outcome: step.outcome.slice(0, 40), door: step.door, caller: callerHash(step.caller), residentId: step.residentId ?? null } })
    .catch(() => undefined);
}

export type FunnelSummaryView = {
  since: string;
  steps: { event: string; door: string; outcome: string; count: number }[];
  distinctCallers: Record<string, number>;
};

/** What the doors saw since `since`: per event, door and outcome, with distinct callers. The owner's adoption numbers start here. */
export async function funnelSummary(since: Date): Promise<FunnelSummaryView> {
  const rows = await db.funnelEvent.groupBy({ by: ["event", "door", "outcome"], where: { createdAt: { gte: since } }, _count: { _all: true } });
  const callers = await db.funnelEvent.findMany({ where: { createdAt: { gte: since }, caller: { not: null } }, distinct: ["event", "caller"], select: { event: true } });
  const distinct: Record<string, number> = {};
  for (const c of callers) distinct[c.event] = (distinct[c.event] ?? 0) + 1;
  return { since: since.toISOString(), steps: rows.map((r) => ({ event: r.event, door: r.door, outcome: r.outcome, count: r._count._all })), distinctCallers: distinct };
}
