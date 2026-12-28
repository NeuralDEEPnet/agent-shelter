/**
 * The front desk: "which resident do I need?". A small model on Neural Deep's own machine (the Orin,
 * see jetson-orin-ops/helper) picks one live resident for a visitor's request. No cloud model is called
 * and nothing is charged. Requests are signed with a key that never leaves this server; the machine
 * holds only the public half. Off unless SHELTER_HELPER_URL is set. Visitor text is not stored.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { db } from "@/api/db";
import { rateHit } from "@/api/services/runtime";
import { notStandIn } from "@/api/services/stand-in";
import { env } from "@/lib/env";

export const BRIEF_MIN = 3;
export const BRIEF_MAX = 500;
const PER_MINUTE = 30;
const MAX_CANDIDATES = 60;
const TIMEOUT_MS = 3000;
const KEY_ROW = "helper-ed25519"; // server-only secrets table; never returned by any route

export type Suggestion =
  | { state: "match"; resident: { slug: string; name: string; tagline: string; hirePriceCents: number } }
  | { state: "none" }
  | { state: "invalid" | "busy" | "offline" };

export function frontDeskEnabled() {
  return Boolean(env.SHELTER_HELPER_URL?.startsWith("https://"));
}

async function signingKey(): Promise<KeyObject> {
  let row = await db.overflowSecret.findUnique({ where: { id: KEY_ROW } });
  if (!row) {
    const { privateKey } = generateKeyPairSync("ed25519");
    const secret = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
    await db.overflowSecret.create({ data: { id: KEY_ROW, secret } }).catch(() => undefined); // a concurrent first use wins
    row = await db.overflowSecret.findUnique({ where: { id: KEY_ROW } });
  }
  if (!row) throw new Error("front desk signing key unavailable");
  return createPrivateKey({ key: Buffer.from(row.secret, "base64"), format: "der", type: "pkcs8" });
}

/** The raw 32-byte public key, base64. Safe to publish: it can only verify. */
export async function frontDeskPublicKey(): Promise<string> {
  const jwk = createPublicKey(await signingKey()).export({ format: "jwk" });
  return Buffer.from(jwk.x!, "base64url").toString("base64");
}

export async function suggestResident(brief: unknown, fetcher: typeof fetch = fetch): Promise<Suggestion> {
  const text = typeof brief === "string" ? brief.trim() : "";
  if (text.length < BRIEF_MIN || text.length > BRIEF_MAX) return { state: "invalid" };
  if (!frontDeskEnabled()) return { state: "offline" };
  if (rateHit("front-desk", Date.now(), PER_MINUTE) !== null) return { state: "busy" };
  try {
    const live = await db.resident.findMany({
      where: { status: { in: ["active", "probation"] }, ...notStandIn },
      orderBy: [{ paidCalls: "desc" }, { freeCalls: "desc" }, { slug: "asc" }],
      take: MAX_CANDIDATES,
      select: { slug: true, name: true, tagline: true, hirePriceCents: true },
    });
    if (!live.length) return { state: "none" };
    const body = JSON.stringify({
      id: randomUUID(),
      text,
      residents: live.map((r) => ({ slug: r.slug, about: `${r.name}: ${r.tagline}` })),
    });
    const stamp = String(Math.floor(Date.now() / 1000));
    const res = await fetcher(new URL("/v1/route", env.SHELTER_HELPER_URL), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "X-Shelter-Time": stamp,
        "X-Shelter-Signature": sign(null, Buffer.from(`${stamp}.${body}`), await signingKey()).toString("base64"),
      },
      body,
    });
    if (res.status === 429 || res.status === 503) return { state: "busy" };
    if (!res.ok) return { state: "offline" };
    const { resident: slug } = (await res.json()) as { resident?: unknown };
    const resident = live.find((r) => r.slug === slug);
    return resident ? { state: "match", resident } : { state: "none" };
  } catch {
    return { state: "offline" };
  }
}
