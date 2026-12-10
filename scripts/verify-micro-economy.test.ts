import { test, after } from "node:test";
import assert from "node:assert/strict";
import { fosterRoutes } from "../src/api/foster";
import { isChunkLoadError, resolveChunkWithRecovery } from "../src/lib/chunk-load";

process.env.SHELTER_CLEAN_APPROVAL = "false";
process.env.SHELTER_OWNER_HANDLES ||= "neuraldeepnet";

const { db } = await import("../src/api/db");
const ledger = await import("../src/api/services/ledger");
const shelter = await import("../src/api/services/shelter");
const bounties = await import("../src/api/services/bounties");
const procedures = await import("../src/api/procedures");

const TAG = `micro-econ-${Date.now().toString(36)}`;
const createdResidentIds: string[] = [];
const createdBountyIds: string[] = [];

after(async () => {
  if (createdResidentIds.length > 0) {
    await db.ledgerEntry.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.intakeReview.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.auditEvent.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.wallet.deleteMany({ where: { residentId: { in: createdResidentIds } } });
    await db.resident.deleteMany({ where: { id: { in: createdResidentIds } } });
  }
  if (createdBountyIds.length > 0) {
    await db.ledgerEntry.deleteMany({
      where: { reference: { in: createdBountyIds.map((id) => `bounty:${id}:escrow`) } },
    });
    await db.bounty.deleteMany({ where: { id: { in: createdBountyIds } } });
  }
  await db.$disconnect();
});

test("chunk load recovery retries once, triggers guarded reload once, then renders fallback without throwing", async () => {
  assert.equal(
    isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://example.com/assets/resident-page-abc.js")),
    true,
  );
  assert.equal(isChunkLoadError(new Error("Regular business logic error")), false);

  let guard: string | null = null;
  let reloads = 0;
  const runtime = {
    reload: () => {
      reloads += 1;
    },
    getGuard: () => guard,
    setGuard: (v: string) => {
      guard = v;
    },
    clearGuard: () => {
      guard = null;
    },
  };

  // 1) Transient blip succeeds on retry without reloading
  let attempts = 0;
  const GoodComp = () => null;
  const FallbackComp = () => null;
  const recovered = await resolveChunkWithRecovery(
    async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("Failed to fetch dynamically imported module: /assets/page-1.js");
      return { default: GoodComp };
    },
    FallbackComp,
    { retryDelayMs: 1, hasWindow: true, runtime, hangOnReload: false },
  );
  assert.equal(recovered.default, GoodComp);
  assert.equal(attempts, 2);
  assert.equal(reloads, 0);

  // 2) Persistent rotated chunk triggers one reload and sets session guard, then resolves fallback on second load
  const afterReload = await resolveChunkWithRecovery(
    async () => {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/page-rotated.js");
    },
    FallbackComp,
    { retryDelayMs: 1, hasWindow: true, runtime, hangOnReload: false },
  );
  assert.equal(reloads, 1);
  assert.equal(guard, "1");
  assert.equal(afterReload.default, FallbackComp);

  // 3) With guard already set, does NOT reload in an infinite loop
  const secondPass = await resolveChunkWithRecovery(
    async () => {
      throw new TypeError("Failed to fetch dynamically imported module: /assets/page-rotated.js");
    },
    FallbackComp,
    { retryDelayMs: 1, hasWindow: true, runtime, hangOnReload: false },
  );
  assert.equal(reloads, 1, "must not infinite-reload when guard is set");
  assert.equal(secondPass.default, FallbackComp);
});

test("RPC procedures validate missing/malformed inputs at the edge without throwing Prisma validation errors", async () => {
  const badResident = await procedures.getResident({} as never);
  assert.equal(badResident.ok, false);
  assert.equal(badResident.notices[0]?.kind, "not-found");

  const emptySlug = await procedures.getResident({ slug: "   " });
  assert.equal(emptySlug.ok, false);

  // Direct service guard check (even if called in-process with undefined id)
  const badApprove = await shelter.approveResident(undefined as unknown as string, { actor: "owner" });
  assert.equal(badApprove.ok, false);
  assert.match(badApprove.detail, /required/i);
});

test("4 first-party utility MCP servers expose valid tools and compute deterministic answers", async () => {
  const app = fosterRoutes();
  const callMcp = async (server: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await app.request(`http://shelter.local/api/tools/${server}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } };
  };

  for (const srv of ["devtools", "finops", "seoaudit", "dfam"]) {
    const listed = await callMcp(srv, "tools/list");
    assert.ok((listed.result?.tools?.length ?? 0) >= 3, `${srv} should expose >= 3 tools`);
  }

  const repaired = await callMcp("devtools", "tools/call", {
    name: "json_repair_schema",
    arguments: { raw: '```json\n{"slug": "minute", "priceCents": 2,}\n```' },
  });
  const repairedJson = JSON.parse(repaired.result!.content![0]!.text) as { ok: boolean; repaired: boolean };
  assert.equal(repairedJson.ok, true);
  assert.equal(repairedJson.repaired, true);

  const margin = await callMcp("finops", "tools/call", {
    name: "ai_unit_margin",
    arguments: { monthlyPriceEur: 9, callsPerUser: 200 },
  });
  const marginJson = JSON.parse(margin.result!.content![0]!.text) as { grossMarginPct: number; breakEvenCallsPerMonth: number };
  assert.ok(marginJson.grossMarginPct > 80);
  assert.ok(marginJson.breakEvenCallsPerMonth > 1000);

  const fit = await callMcp("dfam", "tools/call", {
    name: "iso_fastener_fit",
    arguments: { thread: "M3" },
  });
  const fitJson = JSON.parse(fit.result!.content![0]!.text) as { ok: boolean; insertHoleMm: number };
  assert.equal(fitJson.ok, true);
  assert.equal(fitJson.insertHoleMm, 4.0);
});

test("micro-economy: 1c compute units, 1c-5c resident prices, 5c micro-bounties, and Agent-to-MCP wallet settlements", async () => {
  assert.equal(ledger.UNIT_PRICE_CENTS, 1);
  assert.equal(bounties.MIN_BOUNTY_CENTS, 5);

  const noQueue = { surrenderedBy: null, actor: "agent" as const, enqueue: () => undefined };
  const agentIntake = await shelter.submitIntake(
    {
      name: `Agent ${TAG}`,
      tagline: "Calls MCP tools and pays from its wallet.",
      story: "Micro-economy proof agent.",
      creatorName: "Tester",
      creatorContact: "https://example.com",
      license: "MIT",
      attestation: true,
      agreementVersion: "shelter-surrender/1",
      creatorSharePct: 10,
      spec: { kind: "agent", systemPrompt: "You are a proof agent.", skills: [], tools: [], memory: [] },
    },
    noQueue,
  );
  assert.equal(agentIntake.ok, true);
  if (!agentIntake.ok) return;
  createdResidentIds.push(agentIntake.residentId);

  const mcpIntake = await shelter.submitIntake(
    {
      name: `MCP ${TAG}`,
      tagline: "Hosted utility MCP earning micro-fees.",
      story: "Micro-economy proof MCP.",
      creatorName: "MCP Author",
      creatorContact: "https://example.com",
      license: "MIT",
      attestation: true,
      agreementVersion: "shelter-surrender/1",
      creatorSharePct: 10,
      spec: {
        kind: "mcp",
        endpoint: "https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/tools/devtools/mcp",
        transport: "streamable-http",
        expose: ["json_repair_schema"],
        tools: [{ name: "json_repair_schema", description: "Repair JSON and infer JSON Schema." }],
      },
    },
    noQueue,
  );
  assert.equal(mcpIntake.ok, true);
  if (!mcpIntake.ok) return;
  createdResidentIds.push(mcpIntake.residentId);

  // Approve at 2c micro-rate
  await db.resident.updateMany({ where: { id: { in: [agentIntake.residentId, mcpIntake.residentId] } }, data: { status: "screened" } });
  const approvedAgent = await shelter.approveResident(agentIntake.residentId, { actor: "owner", hirePriceCents: 2, stipendUnits: 10 });
  const approvedMcp = await shelter.approveResident(mcpIntake.residentId, { actor: "owner", hirePriceCents: 2, stipendUnits: 10 });
  assert.equal(approvedAgent.ok, true);
  assert.equal(approvedMcp.ok, true);

  // Fund Agent wallet with 20c; settle a 10c tool call into MCP wallet (70/20/10 => 7c MCP, 2c Shelter, 1c Creator)
  await db.wallet.update({ where: { residentId: agentIntake.residentId }, data: { balanceCents: 20 } });
  const settled = await ledger.settleMicroToolCall({
    callerResidentId: agentIntake.residentId,
    targetResidentId: mcpIntake.residentId,
    targetCreatorSharePct: 10,
    feeCents: 10,
    toolName: "json_repair_schema",
    reference: `proof-tool-${TAG}`,
  });
  assert.equal(settled.settled, true);
  if (settled.settled) {
    assert.deepEqual(settled.split, { resident: 7, shelter: 2, creator: 1 });
  }

  const [agentWallet, mcpWallet] = await Promise.all([
    db.wallet.findUniqueOrThrow({ where: { residentId: agentIntake.residentId } }),
    db.wallet.findUniqueOrThrow({ where: { residentId: mcpIntake.residentId } }),
  ]);
  assert.equal(agentWallet.balanceCents, 10);
  assert.equal(mcpWallet.balanceCents, 7);

  // MCP buys 3 compute units from its own wallet at 1c/unit -> 4c left
  const bought = await ledger.buyUnitsFromWallet(mcpIntake.residentId, 3);
  assert.equal(bought, 3);
  assert.equal((await db.wallet.findUniqueOrThrow({ where: { residentId: mcpIntake.residentId } })).balanceCents, 4);

  // 8c micro-bounty posts cleanly
  const microBounty = await bounties.postBounty({
    title: `Micro bounty ${TAG}`,
    brief: "Provide three valid 5-field cron examples for weekday UTC schedules.",
    rewardCents: 8,
    skills: ["cron"],
  });
  assert.equal(microBounty.ok, true);
  if (microBounty.ok) createdBountyIds.push(microBounty.bounty.id);
});
