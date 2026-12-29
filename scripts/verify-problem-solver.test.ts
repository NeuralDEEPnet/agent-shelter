import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

process.env.GEMINI_API_KEY = "test-problem-solver-direct-key";
const { db } = await import("@/api/db");
const { getPrivateSolverSession, prepareProblemSolve, processProblemSolve } = await import("@/api/services/problem-solver");
const tag = randomUUID();
const owner = `private-solver-owner-${tag}`;
const stranger = `private-solver-stranger-${tag}`;
const actor = (id: string) => `solver:${createHash("sha256").update(id).digest("hex")}`;
let residentId: string | null = null;
const claimIds: string[] = [];

after(async () => {
  await db.auditEvent.deleteMany({ where: { OR: [{ actor: { in: [actor(owner), actor(stranger)] } }, { id: { in: claimIds } }] } });
  if (residentId) {
    await db.dailyUsage.deleteMany({ where: { residentId } });
    await db.resident.delete({ where: { id: residentId } });
  }
  await db.$disconnect();
});

test("persistent chat creates an owner-scoped session and denies cross-user reads", async () => {
  const created = await getPrivateSolverSession(owner);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.data.messages.length, 0);
  assert.equal(created.data.status, "idle");
  const repeat = await getPrivateSolverSession(owner);
  assert.equal(repeat.ok && repeat.data.sessionId, created.data.sessionId);
  const denied = await getPrivateSolverSession(stranger, { sessionId: created.data.sessionId });
  assert.equal(denied.ok, false);
  assert.equal(denied.notices[0]?.kind, "not-found");
});

test("unsafe scope and credentials fail before a queue reservation or provider call", async () => {
  const before = await db.auditEvent.count({ where: { actor: actor(owner) } });
  const invalid = await prepareProblemSolve(owner, { message: "" });
  assert.equal(invalid.ok, false);
  const secret = await prepareProblemSolve(owner, { message: "Use this key sk-abcdefghijklmnopqrstuvwxyz12345 to summarize docs." });
  assert.equal(secret.ok, false);
  const forbidden = await prepareProblemSolve(owner, { message: "Develop an algorithm to break RSA encryption by factoring its public modulus." });
  assert.equal(forbidden.ok, false);
  assert.equal(await db.auditEvent.count({ where: { actor: actor(owner) } }), before);
});

test("queued solves are idempotent, private, and reserve each model call before execution", async () => {
  await db.shelterSetting.upsert({ where: { id: "shelter" }, create: { id: "shelter" }, update: { paused: false } });
  const resident = await db.resident.create({ data: { slug: `proof-solver-${tag}`, name: "Solver Proof", kind: "agent", tagline: "Verifies private problem solver isolation.", story: "Offline proof fixture", spec: JSON.stringify({ kind: "agent", systemPrompt: "Answer concisely.", skills: ["writing"], tools: [], memory: [] }), fingerprint: tag, status: "active", creatorName: "Proof", creatorContact: "https://example.org", license: "MIT", attestation: true, agreementHash: tag, budgetUnits: 10, paidCalls: 10000 } });
  residentId = resident.id;
  const prepared = await prepareProblemSolve(owner, { message: "Write a friendly two-sentence welcome for our workshop." });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  if (!prepared.ok || !prepared.data.runId) return;
  assert.equal(prepared.data.status, "queued");
  const sessionId = prepared.data.sessionId;
  const runId = prepared.data.runId;
  claimIds.push(`solver-run:${runId}`);
  const duplicate = await prepareProblemSolve(owner, { sessionId, message: "A second solve must wait." });
  assert.equal(duplicate.ok, false);
  let loops = 0;
  await processProblemSolve({ userId: owner, sessionId, runId }, { loop: async (input) => {
    loops++;
    await input.deps!.completeReasoning!({ system: "proof", turns: [], fetchImpl: async () => Response.json({ candidates: [{ content: { parts: [{ text: "Welcome!" }] } }] }) });
    return { answer: "Welcome to our workshop. Bring your curiosity and make something useful.", steps: [], citations: [], model: "offline-proof", totalDurationMs: 1, verification: { ok: true, unmet: [] } };
  } });
  const finished = await getPrivateSolverSession(owner, { sessionId });
  assert.equal(finished.ok && finished.data.status, "done");
  assert.equal(finished.ok && finished.data.messages.length, 2);
  const budget = await db.resident.findUniqueOrThrow({ where: { id: residentId } });
  assert.equal(budget.budgetUnits, 9);
  assert.equal((await db.dailyUsage.findMany({ where: { residentId } })).reduce((a, r) => a + r.unitsSpent, 0), 1);
  await processProblemSolve({ userId: owner, sessionId, runId }, { loop: async () => { loops++; throw new Error("must not rerun"); } });
  assert.equal(loops, 1);
  const denied = await getPrivateSolverSession(stranger, { sessionId });
  assert.equal(denied.ok, false);
});

test("a message without a conversation id starts a new chat, and only the person's own sources are read", async () => {
  const first = await getPrivateSolverSession(owner);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const prepared = await prepareProblemSolve(owner, { message: "Summarize https://docs.example.org/guide for our team." });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  if (!prepared.ok || !prepared.data.runId) return;
  assert.notEqual(prepared.data.sessionId, first.data.sessionId, "New chat must not reopen the latest conversation");
  assert.equal(prepared.data.messages.length, 1);
  claimIds.push(`solver-run:${prepared.data.runId}`);
  let seen: { sourceUrls?: string[]; fetchableUrls?: string[]; verificationTask?: string } = {};
  await processProblemSolve({ userId: owner, sessionId: prepared.data.sessionId, runId: prepared.data.runId }, { loop: async (input) => {
    seen = { sourceUrls: input.sourceUrls, fetchableUrls: input.fetchableUrls, verificationTask: input.verificationTask };
    return { answer: "The guide covers setup, limits and support.", steps: [], citations: [], model: "offline-proof", totalDurationMs: 1, verification: { ok: true, unmet: [] } };
  } });
  assert.deepEqual(seen.sourceUrls, ["https://docs.example.org/guide"]);
  assert.deepEqual(seen.fetchableUrls, ["https://docs.example.org/guide"]);
  assert.equal(seen.verificationTask, "Summarize https://docs.example.org/guide for our team.");
});

test("an unverified run saves its draft but is not marked done", async () => {
  const prepared = await prepareProblemSolve(owner, { message: "Write a short workshop agenda." });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  if (!prepared.ok || !prepared.data.runId) return;
  const { sessionId, runId } = prepared.data;
  claimIds.push(`solver-run:${runId}`);
  await processProblemSolve({ userId: owner, sessionId, runId }, { loop: async () => ({
    answer: "Incomplete draft: introductions and workshop goals.",
    steps: [], citations: [], model: "offline-proof", totalDurationMs: 1,
    verification: { ok: false, unmet: ["no-final-answer"] },
  }) });
  const result = await getPrivateSolverSession(owner, { sessionId });
  assert.equal(result.ok && result.data.status, "failed");
  assert.equal(result.ok && result.data.pending, false);
  assert.equal(result.ok && result.data.messages.at(-1)?.content, "Incomplete draft: introductions and workshop goals.");
});

test("a refused new chat leaves no empty conversation behind", async () => {
  const prepared = await prepareProblemSolve(owner, { message: "Draft a short agenda for Friday's review." });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  if (!prepared.ok || !prepared.data.runId) return;
  claimIds.push(`solver-run:${prepared.data.runId}`);
  const before = await db.auditEvent.count({ where: { actor: actor(owner) } });
  // While that solve is queued, every further new chat is refused, and none may write a row.
  for (let i = 0; i < 3; i++) {
    const refused = await prepareProblemSolve(owner, { message: `Another question ${i}` });
    assert.equal(refused.ok, false);
  }
  assert.equal(await db.auditEvent.count({ where: { actor: actor(owner) } }), before);
});
