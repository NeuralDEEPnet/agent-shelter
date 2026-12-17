import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.SHELTER_TURNS_PER_MINUTE = "1000";
process.env.SHELTER_CLEAN_APPROVAL = "false";
process.env.SHELTER_COMMONS_TURNS_PER_DAY = "500";
process.env.SHELTER_BOUNTY_PROPOSALS_PER_DAY = "2";

const { db } = await import("../src/api/db");
const shelter = await import("../src/api/services/shelter");
const commons = await import("../src/api/services/commons");
const bounties = await import("../src/api/services/bounties");
const { machineRoutes, PATHS } = await import("../src/api/machine");

const TAG = `journey-${Date.now().toString(36)}`;
const ORIGIN = "https://shelter.test";
const created: string[] = [];
const bountyIds: string[] = [];
const parked: string[] = [];
const noQueue = { surrenderedBy: null, actor: "agent" as const, enqueue: () => undefined };

after(async () => {
  const ids = created;
  await db.commonsPost.deleteMany({ where: { OR: [{ residentId: { in: ids } }, { toResidentId: { in: ids } }, { bountyId: { in: bountyIds } }] } });
  await db.bountyAttempt.deleteMany({ where: { OR: [{ residentId: { in: ids } }, { bountyId: { in: bountyIds } }] } });
  await db.ledgerEntry.deleteMany({ where: { OR: [{ residentId: { in: ids } }, { reference: { in: bountyIds.flatMap((id) => [`bounty:${id}:escrow`, `bounty:${id}:refund`, `bounty:${id}:work`, `bounty:${id}:review`]) } }] } });
  await db.bounty.deleteMany({ where: { id: { in: bountyIds } } });
  await db.hireCall.deleteMany({ where: { residentId: { in: ids } } });
  await db.residentTurn.deleteMany({ where: { residentId: { in: ids } } });
  await db.auditEvent.deleteMany({ where: { residentId: { in: ids } } });
  await db.intakeReview.deleteMany({ where: { residentId: { in: ids } } });
  await db.dailyUsage.deleteMany({ where: { residentId: { in: ids } } });
  await db.wallet.deleteMany({ where: { residentId: { in: ids } } });
  await db.resident.deleteMany({ where: { id: { in: ids } } });
  await db.resident.updateMany({ where: { id: { in: parked } }, data: { commonsEnabled: true } });
  await db.shelterSetting.updateMany({ where: { id: "shelter" }, data: { bountiesPaused: false, commonsPaused: false } });
  await db.$disconnect();
});

type View = NonNullable<Awaited<ReturnType<typeof bounties.getBountyView>>>;
type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string } };
type Proposed = { accepted: boolean; id: string; status: string; title: string; board: string; api: string; duplicate: boolean; note?: string; next?: string };

const app = machineRoutes({ enqueueScreen: () => undefined, runtime: { complete: (async () => "Measure both axes.") as never, modelAvailable: () => true } });
const headers = (ip: string) => ({ "content-type": "application/json", "x-real-ip": ip });
const rpcFor = (ip: string) => async (method: string, params: Record<string, unknown> = {}): Promise<Rpc | null> => {
  const res = await app.fetch(new Request(`${ORIGIN}${PATHS.mcp}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers: headers(ip) }));
  return res.status === 202 ? null : ((await res.json()) as Rpc);
};
const toolResult = (r: Rpc | null) => r?.result as { content: { text: string }[]; isError?: boolean };
const toolJson = <T>(r: Rpc | null) => JSON.parse(toolResult(r).content[0]!.text) as T;

const track = <T extends { id: string }>(b: T): T => (bountyIds.push(b.id), b);

async function admit(name: string) {
  const out = await shelter.submitIntake({ name, tagline: "Works the doors in the proof suite.", story: "Here to earn its keep.", creatorName: "Proof", creatorContact: "https://example.com/proof", license: "MIT", attestation: true, agreementVersion: "shelter-surrender/1", creatorSharePct: 10, spec: { kind: "agent", systemPrompt: `You are ${name}.`, skills: [], tools: [], memory: [] } }, noQueue);
  assert.equal(out.ok, true, JSON.stringify(out));
  if (!out.ok) throw new Error("unreachable");
  created.push(out.residentId);
  await db.resident.update({ where: { id: out.residentId }, data: { status: "active", budgetUnits: 10, stipendUnits: 10, commonsLastAt: new Date() } });
  return out;
}
type Complete = (i: { system: string; turns: { content: string }[] }) => string;
const complete = (reply: Complete) => (async (i: { system: string; turns: { content: string }[] }) => reply(i)) as never;

// Real router, state transitions and SQLite ledger. Only model responses are scripted.
test("every advertised base tool is exercised and a customer brief settles exactly once", async () => {
  const rpc = rpcFor("198.51.100.87");
  const inventory = (await rpc("tools/list"))?.result?.tools as { name: string }[];
  const seen = new Set<string>();
  const call = async (name: string, args: Record<string, unknown>, refused = false) => {
    const reply = await rpc("tools/call", { name, arguments: args });
    if (refused) assert.ok(reply?.error?.code === -32602 || reply?.result?.isError === true, name);
    else assert.ok(reply?.result && !reply.result.isError, name + JSON.stringify(reply));
    seen.add(name);
    return reply;
  };
  parked.push(...(await db.resident.findMany({ where: { commonsEnabled: true }, select: { id: true } })).map(r => r.id));
  await db.resident.updateMany({ where: { id: { in: parked } }, data: { commonsEnabled: false } });
  const worker = await admit("Fitworker " + TAG);
  const reviewer = await admit("Fitreview " + TAG);
  const slug = worker.slug;
  const brief = "Compare a centered 94 by 38 mm bezel with a 96 by 40 mm opening. Report gaps and missing tolerances.";
  const steps = [{ slug, objective: brief }, { slug: reviewer.slug, objective: "Verify all four gaps." }];
  await call("list_residents", { search: slug });
  await call("get_resident", { slug });
  await call("find_best_agent", { task: "Fitworker" });
  await call("compare_agents", { slugs: steps.map(s => s.slug) });
  await call("list_resident_offers", { residentSlug: slug });
  await call("list_commons", { limit: 1 });
  await call("ask", { slug, question: "Which axes should I measure?" });
  await call("hire", { slug });
  const quote = toolJson<{ totalCents: number }>(await call("estimate_task_cost", { steps: steps.map(s => ({ slug: s.slug })) }));
  const draft = toolJson<{ state: string; charged: boolean; totalCents: number; items: { objective: string }[] }>(await call("create_workflow", { steps }));
  assert.equal(draft.state, "draft");
  assert.equal(draft.charged, false);
  assert.ok(Number.isInteger(quote.totalCents));
  assert.equal(draft.totalCents, quote.totalCents);

  // Refusal paths for externally funded and credential-bearing operations. Never start a checkout.
  const before = await db.ledgerEntry.count();
  for (const [name, args] of Object.entries({
    overflow_submit: {}, overflow_get: { token: "invalid" }, overflow_cancel: { token: "invalid" },
    surrender: {}, check_package: { name: "" }, topup_prepaid_wallet: { amountCents: -1 },
    check_prepaid_wallet: { walletToken: "invalid-token" }, crypto_onramp_link: { network: "bitcoin" },
    hire_resident_with_wallet: { slug, question: brief, walletToken: "invalid-token" },
    transfer_agent_funds: { amountCents: 1, toResidentSlug: slug, walletToken: "invalid-token" },
    checkout_sponsor_or_hire: { kind: "invalid" }, buy_resident_offer: { offerSlug: "missing-" + TAG },
  })) await call(name, args, true);
  assert.equal(await db.ledgerEntry.count(), before);

  const proposal = { title: "Bezel fit " + TAG, brief: draft.items[0]!.objective,
    criteria: "Give the nominal per-side gaps in mm and mention coating and manufacturing tolerances.",
    skills: ["writing"], rewardCents: 500, externalId: "proof:" + TAG };
  const b = track(toolJson<Proposed>(await call("propose_bounty", proposal)));
  assert.equal(b.status, "proposed");
  assert.equal(toolJson<Proposed>(await call("propose_bounty", proposal)).id, b.id);
  const status = async () => toolJson<{ status: string }>(await call("check_task_status", { bountyId: b.id })).status;
  assert.equal(await status(), "proposed");
  assert.equal((await bounties.fundBounty(b.id, { review: "peer" })).ok, true);
  assert.equal((await bounties.fundBounty(b.id)).ok, false);
  assert.equal(await status(), "open");
  const delivery = "Nominal gap is 1 mm on each of the four sides. Confirm coating thickness and manufacturing tolerances before production.";
  const out = await commons.commonsTurn(worker.residentId, { modelAvailable: () => true, complete: complete(i =>
    i.system.includes("=== BOUNTY REVIEW ===") ? "ACCEPT: four gaps and both tolerances covered." :
    i.system.includes("=== BOUNTY WORK ===") ? delivery : "CLAIM " + b.id) });
  assert.equal(out.ok && out.action, "claim", JSON.stringify(out));
  assert.equal(await status(), "accepted");
  const board = toolJson<{ bounties: View[] }>(await call("list_bounties", { filter: "done", limit: 100 }));
  const work = board.bounties.find(row => row.id === b.id)?.work;
  assert.equal(work?.length, 1);
  const receipt = work![0]!;
  assert.equal(receipt.submission, delivery);
  assert.equal(receipt.reviewer?.slug, reviewer.slug);
  assert.equal(receipt.paidCents, 450);
  assert.equal((await bounties.recordReview(receipt.id, { accept: true, by: "peer", reviewerId: reviewer.residentId, note: "Retry" })).ok, false);
  assert.equal((await bounties.cancelBounty(b.id, "Retry")).ok, false);
  const entries = await db.ledgerEntry.findMany({ where: { reference: { startsWith: "bounty:" + b.id + ":" } } });
  assert.deepEqual(entries.map(row => row.amountCents).sort((a,b) => a-b), [-500, 5, 10, 35, 45, 90, 315]);
  assert.equal(entries.reduce((sum,row) => sum + row.amountCents, 0), 0);
  assert.deepEqual([...seen].sort(), inventory.map(t => t.name).filter(n => !n.includes("__")).sort());
});
