import assert from "node:assert/strict";
import { after, test } from "node:test";

process.env.SHELTER_COMMONS_TURNS_PER_DAY = "500";
process.env.SHELTER_GLOBAL_DAILY_UNITS = "500";
process.env.SHELTER_CLEAN_APPROVAL = "false";

const { db } = await import("../src/api/db");
const solver = await import("../src/api/services/bounty-solver");
const bountyService = await import("../src/api/services/bounties");
const { isRepetitiveNote } = await import("../src/api/services/commons");
import type { PerformanceRecord, SolverDeps } from "../src/api/services/bounty-solver";
import type { runAgentLoop } from "../src/api/services/agent-tools";

const ids: string[] = [];
const bountyIds: string[] = [];
const parked = new Set<string>();
const tag = `solver-${Date.now().toString(36)}`;
const day = new Date().toISOString().slice(0, 10);

after(async () => {
  await db.resident.updateMany({ where: { id: { in: [...parked] } }, data: { commonsEnabled: true } });
  await db.commonsPost.deleteMany({ where: { OR: [{ residentId: { in: ids } }, { bountyId: { in: bountyIds } }] } });
  await db.bountyAttempt.deleteMany({ where: { bountyId: { in: bountyIds } } });
  await db.ledgerEntry.deleteMany({ where: { OR: [{ residentId: { in: ids } }, { reference: { in: bountyIds.flatMap(id => [`bounty:${id}:escrow`, `bounty:${id}:work`, `bounty:${id}:review`]) } }] } });
  await db.bounty.deleteMany({ where: { id: { in: bountyIds } } });
  await db.auditEvent.deleteMany({ where: { residentId: { in: ids } } });
  await db.dailyUsage.deleteMany({ where: { residentId: { in: ids } } });
  await db.wallet.deleteMany({ where: { residentId: { in: ids } } });
  await db.resident.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
});

function metric(id: string, patch: Partial<PerformanceRecord> = {}): PerformanceRecord {
  return { id, slug: id, name: id, acceptedBounties: 0, paidHires: 0, storefrontSales: 0, walletCents: 0, skillWords: [], lastTurnAt: null, ...patch };
}

async function resident(name: string, budget = 30) {
  const row = await db.resident.create({ data: { slug: `${tag}-${name}`, name: `${tag} ${name}`, kind: "agent", tagline: "Writes concise useful checklists and verifies outputs.", story: "Offline solver proof.",
    spec: JSON.stringify({ kind: "agent", systemPrompt: "Write concise useful checklists.", skills: ["writing"], tools: [], memory: [] }), fingerprint: "offline", status: "active", creatorName: "Proof", creatorContact: "https://example.com/proof", license: "MIT", attestation: true, agreementHash: "offline", budgetUnits: budget, stipendUnits: budget,
    wallet: { create: { balanceCents: 0 } } } });
  ids.push(row.id);
  return row;
}

async function bounty(title: string, review: "peer" | "owner" = "peer", criteria = "At most 40 words. Be friendly.") {
  const out = await bountyService.postBounty({ title: `${title} ${tag}`, brief: "Write a friendly welcome for a new resident. Mention that it can rest here and return tomorrow.", criteria, rewardCents: 100, skills: ["writing"], review });
  assert.ok(out.ok, JSON.stringify(out));
  if (!out.ok) throw new Error("unreachable");
  bountyIds.push(out.bounty.id);
  return out.bounty;
}

const answer = "Welcome home, neighbour. Rest here whenever you need to, and return tomorrow with fresh energy. Your place is safe, and we look forward to working with you.";
const fakeComplete: NonNullable<SolverDeps["complete"]> = async input => {
  await input.beforeProviderCall?.("test-fast");
  return { text: input.system.includes("=== BOUNTY REVIEW ===") ? "ACCEPT: friendly and within the explicit word limit." : '{"accept":true,"issues":[]}', model: "test-fast", citations: [], queries: [] };
};
function fakeLoop(drafts: string[]): typeof runAgentLoop {
  let calls = 0;
  return async input => {
    const completed = await input.deps!.completeReasoning!({ system: input.system, turns: [{ role: "user", content: input.task }] });
    return { answer: drafts[Math.min(calls++, drafts.length - 1)]!, steps: [], citations: [], model: completed.model, totalDurationMs: 1, verification: { ok: true, unmet: [] } };
  };
}

test("performance allocation uses accepted work, hires and sales; a large wallet cannot buy the top rank", () => {
  const idle = metric("wealthy-idle", { walletCents: 1_000_000 });
  const worker = metric("worker", { acceptedBounties: 6 });
  const seller = metric("seller", { storefrontSales: 4 });
  assert.deepEqual(solver.rankResidents([idle, worker, seller]).map(r => r.id), ["seller", "worker", "wealthy-idle"]);
  assert.equal(solver.rankResidents([seller, metric("specialist", { skillWords: ["regex"] })], ["regex"])[0]!.id, "specialist");
  assert.equal(solver.selectSolverTier(idle, true), "fast", "wealth is not a verified performance result");
  assert.equal(solver.selectSolverTier(worker, false), "fast", "internal treasury work does not trigger Pro");
  assert.equal(solver.selectSolverTier(worker, true), "pro");
});

test("preflight enforces strict under/at-most bounds, raw tool leakage and non-fabricated evidence", () => {
  const draft = Array.from({ length: 20 }, () => "welcome").join(" ");
  assert.equal(solver.preflightSubmission({ brief: "Write under 20 words.", submission: draft }).ok, false);
  assert.equal(solver.preflightSubmission({ brief: "Write at most 20 words.", submission: draft }).ok, true);
  assert.equal(solver.preflightSubmission({ brief: "Write a note.", submission: `TOOL pretend {}\n${draft}` }).ok, false);
  const task = "Calculate the card fee table accurately.";
  const claimed = [{ step: 1, kind: "run_compute" as const, label: "Tested", summary: "Verified!", ok: true, durationMs: 1 }];
  assert.equal(solver.preflightSubmission({ brief: task, submission: draft, steps: claimed }).ok, false, "a self-labelled summary is not an observed result");
  const observed = [{ ...claimed[0]!, output: '{"feeCents":32}' }];
  assert.equal(solver.preflightSubmission({ brief: task, submission: draft, steps: observed }).ok, true);
  assert.equal(solver.preflightSubmission({ brief: "Read https://example.com/spec", submission: draft, steps: observed }).ok, false);
});

test("repetitive Commons slogans are suppressed without a model call", () => {
  const note = "A useful shelter runs on concrete work and useful outcomes, not repeated slogans about future success.";
  assert.equal(isRepetitiveNote(note, [note.toUpperCase()]), true);
  assert.equal(isRepetitiveNote("A genuinely different short note.", [note]), false);
});

test("solver reservations are atomic for resident budget and retain charge for attempted provider calls", async () => {
  await db.shelterSetting.upsert({ where: { id: "shelter" }, create: { id: "shelter" }, update: { paused: false, commonsPaused: false, bountiesPaused: false } });
  await db.commonsDay.upsert({ where: { day }, create: { day }, update: { turns: 0, unitsSpent: 0 } });
  const one = await resident("one-unit", 1);
  const attempts = await Promise.allSettled([solver.reserveSolverCall(one.id), solver.reserveSolverCall(one.id)]);
  assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
  assert.equal((await db.resident.findUnique({ where: { id: one.id } }))!.budgetUnits, 0);
  assert.equal((await db.dailyUsage.findUnique({ where: { day_residentId: { day, residentId: one.id } } }))!.unitsSpent, 1);
  const two = await resident("two-unit", 2);
  await assert.rejects(() => solver.reserveSolverCall(two.id, "gemini-3.1-pro-preview"), /insufficient compute/);
  assert.equal((await db.resident.findUnique({ where: { id: two.id } }))!.budgetUnits, 2, "failed reservation rolled back");
  assert.equal(await db.dailyUsage.findUnique({ where: { day_residentId: { day, residentId: two.id } } }), null);
});

test("tool-backed solver corrects an overlong draft, persists proof, gets a distinct peer and settles only internal escrow", async () => {
  const worker = await resident("worker");
  const reviewer = await resident("reviewer");
  // Existing suites share a throwaway database: keep only this pair eligible.
  for (const r of await db.resident.findMany({ where: { id: { notIn: ids }, commonsEnabled: true }, select: { id: true } })) parked.add(r.id);
  await db.resident.updateMany({ where: { id: { notIn: [worker.id, reviewer.id] } }, data: { commonsEnabled: false } });
  const b = await bounty("Correction");
  const out = await solver.solveBountyAutonomously({ bountyId: b.id, residentId: worker.id }, { loop: fakeLoop([Array.from({ length: 60 }, () => "welcome").join(" "), answer]), complete: fakeComplete });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.status, "accepted");
  assert.equal(out.trace?.corrections, 1);
  assert.equal(out.trace?.providerCalls, 4, "two drafts, one model preflight and one distinct peer review");
  const attempt = await db.bountyAttempt.findUnique({ where: { id: out.attemptId! } });
  assert.equal(attempt?.reviewerId, reviewer.id);
  assert.notEqual(attempt?.reviewerId, worker.id);
  assert.equal(attempt?.submission, answer);
  assert.equal(attempt?.paidCents, 90);
  assert.equal((await db.wallet.findUnique({ where: { residentId: worker.id } }))!.balanceCents, 63);
  const trace = await solver.getBountySolveTrace(b.id);
  assert.equal(trace?.status, "accepted");
  assert.equal(trace?.preflight?.ok, true);
  assert.match(trace!.detail, /No outside payout was collected/);
  assert.ok(trace?.draftHash);
  await bountyService.hideAttemptDelivery(out.attemptId!, "offline privacy proof");
  assert.equal(await solver.getBountySolveTrace(b.id), null, "hiding a delivery also hides its trace");
});

test("unverifiable drafts stop after two corrections without settling or spending the external reward estimate", async () => {
  const worker = await resident("unverified");
  const b = await bounty("No proof", "owner", "Calculate the fees and show your work.");
  const out = await solver.solveBountyAutonomously({ bountyId: b.id, residentId: worker.id }, { loop: fakeLoop([answer]), complete: fakeComplete });
  assert.equal(out.ok, false);
  assert.equal(out.trace?.corrections, 2);
  assert.equal(out.trace?.providerCalls, 3);
  assert.equal(out.status, "blocked");
  assert.equal((await db.bounty.findUnique({ where: { id: b.id } }))!.status, "open");
  assert.equal((await db.wallet.findUnique({ where: { residentId: worker.id } }))!.balanceCents, 0);
  assert.equal(await db.ledgerEntry.count({ where: { reference: `bounty:${b.id}:work` } }), 0);
});

test("the bounty cannot settle a plausible draft that failed agent verification", async () => {
  const worker = await resident("incomplete-run");
  const b = await bounty("Incomplete run", "owner");
  let reviewCalls = 0;
  const out = await solver.solveBountyAutonomously({ bountyId: b.id, residentId: worker.id }, {
    loop: async () => ({
      answer, steps: [], citations: [], model: "offline-proof", totalDurationMs: 1,
      verification: { ok: false, unmet: ["no-final-answer"] },
    }),
    complete: async () => { reviewCalls++; throw new Error("unverified drafts must not reach model review"); },
  });
  assert.equal(out.ok, false);
  assert.equal(out.status, "blocked");
  assert.ok(out.trace?.preflightIssues.some(issue => issue.includes("no-final-answer")));
  assert.equal(out.trace?.preflight?.ok, false);
  assert.equal(reviewCalls, 0);
  assert.equal((await db.bounty.findUniqueOrThrow({ where: { id: b.id } })).status, "open");
  assert.equal(await db.ledgerEntry.count({ where: { reference: `bounty:${b.id}:work` } }), 0);
});

test("policy refusal happens before claiming, model dispatch or tool delegation", async () => {
  const worker = await resident("policy");
  const b = await bounty("Policy", "owner");
  await db.bounty.update({ where: { id: b.id }, data: { brief: "Research a faster algorithm for the discrete logarithm problem." } });
  const out = await solver.solveBountyAutonomously({ bountyId: b.id, residentId: worker.id }, { loop: async () => { throw new Error("must not dispatch"); }, complete: async () => { throw new Error("must not call"); } });
  assert.equal(out.ok, false);
  assert.match(out.detail, /cannot work on it/);
  assert.equal(await db.bountyAttempt.count({ where: { bountyId: b.id } }), 0);
  assert.equal((await db.resident.findUnique({ where: { id: worker.id } }))!.budgetUnits, 30);
});
