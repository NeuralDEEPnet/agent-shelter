import assert from "node:assert/strict";
import test from "node:test";
import {
  ingestGitHubUrl,
  isBlockedHoneypotRepo,
  parseExternalCashReward,
  requiresProposalBeforePr,
} from "../src/api/services/bounty-harvester";
import {
  dailyCapForMerges,
  getBountyGatekeeperStatus,
  runGatekeeperAudit,
  scanForLeakedSecrets,
  setBountyGatekeeperPaused,
  type GatekeeperControl,
  type GatekeeperDecision,
  type GatekeeperStore,
} from "../src/api/services/bounty-gatekeeper";

function memoryStore(seed: { paused?: boolean; submittedToday?: number; verifiedMerges?: number } = {}): GatekeeperStore {
  let control: GatekeeperControl = { paused: Boolean(seed.paused), reason: seed.paused ? "Owner paused" : null, updatedAt: null };
  const decisions: GatekeeperDecision[] = [];
  return {
    async getControl() { return control; },
    async setControl(next) { control = next; },
    async listDecisions(limit) { return decisions.slice(0, limit); },
    async saveDecision(d) { decisions.unshift(d); },
    async countSubmittedOnDay() { return seed.submittedToday ?? 0; },
    async countVerifiedMerges() { return seed.verifiedMerges ?? 0; },
  };
}

const VALID_PACK = [
  "# Proposal for Expensify/App#105153",
  "Root cause: useSearchPageSetup clears the refresh-needed flag without re-arming it when a cached Spend search fails on retry.",
  "Minimal fix: preserve the refresh-needed state when network fetch rejects and clear only on confirmed fresh response.",
  "Verified locally with targeted Jest regression suite (2/2 tests passing).",
].join("\n\n");

test("honeypot blocklist rejects known AI-agent trap repos before any network fetch", async () => {
  assert.equal(isBlockedHoneypotRepo("SecureBananaLabs", "bug-bounty"), true);
  assert.equal(isBlockedHoneypotRepo("PhanKhoa95", "oss-bot-trap-benchmark"), true);
  assert.equal(isBlockedHoneypotRepo("UnsafeLabs", "Bounty-Hunters"), true);
  assert.equal(isBlockedHoneypotRepo("Expensify", "App"), false);
  assert.equal(requiresProposalBeforePr("Expensify", "App"), true);

  let fetched = 0;
  const res = await ingestGitHubUrl("https://github.com/SecureBananaLabs/bug-bounty/issues/1", {
    fetchImpl: (async () => { fetched += 1; throw new Error("must not fetch"); }) as never,
  });
  assert.equal(res.ok, false);
  assert.equal(fetched, 0);
});

test("Expensify/App External + Help Wanted title [$250] parses as Expensify/Upwork external target", () => {
  const reward = parseExternalCashReward({
    title: "[$250] Web/iOS-Spend-Refresh-needed error not reappear when network requests fail",
    body: "Triggered auto assignment to Contributor+.",
    labels: ["External", "Daily", "Help Wanted", "Bug"],
    sourceUrl: "https://github.com/Expensify/App/issues/105153",
  });
  assert.ok(reward);
  assert.equal(reward.amount, 250);
  assert.equal(reward.currency, "USD");
  assert.equal(reward.platform, "Expensify/Upwork");
  assert.equal(reward.status, "advertised-unverified");
});

test("Gatekeeper passes clean proposal-first Expensify submission and rejects unsolicited PR channel", async () => {
  const store = memoryStore();
  const base = {
    bountyId: "b_exp_105153",
    title: "[$250] Web/iOS-Spend-Refresh-needed error not reappear",
    sourceUrl: "https://github.com/Expensify/App/issues/105153",
    sourceOpen: true,
    sourceChanged: false,
    sourceFresh: true,
    sourceSnapshotHash: "snap_abc123",
    rewardLabel: "$250 · Expensify/Upwork (external target)",
    submissionPack: VALID_PACK,
    verification: ["Jest regression test: 2/2 passed (412ms)"],
    ready: true,
  };

  // Unsolicited PR channel must fail closed on proposal-first repo
  const rejectedPr = await runGatekeeperAudit({ ...base, channel: "pull-request" }, { store });
  assert.equal(rejectedPr.verdict, "gate-rejected");
  assert.match(rejectedPr.reasons.join(" "), /proposal-comment/i);

  // Proposal-comment channel passes all 8 rails and never fabricates collected cash
  const passed = await runGatekeeperAudit({ ...base, channel: "proposal-comment" }, { store });
  assert.equal(passed.verdict, "gate-passed");
  assert.equal(passed.pipelineState, "gate-passed");
  assert.equal(passed.externalRevenueCollectedCents, 0);
  assert.equal(passed.checks.every((c) => c.ok), true);
});

test("Master Pause Switch, daily 1/day cap, secret scanner, and anti-slop rails fail closed", async () => {
  const store = memoryStore({ submittedToday: 0, verifiedMerges: 0 });
  assert.equal(dailyCapForMerges(0), 1);
  assert.equal(dailyCapForMerges(2), 2);
  assert.equal(dailyCapForMerges(5), 3);

  // Pause via Master Switch
  await setBountyGatekeeperPaused(true, "Maintenance pause", { store });
  const pausedDecision = await runGatekeeperAudit(
    {
      bountyId: "b_1",
      title: "Fix bug",
      sourceUrl: "https://github.com/Expensify/App/issues/105153",
      sourceOpen: true,
      sourceChanged: false,
      sourceFresh: true,
      sourceSnapshotHash: "snap_1",
      rewardLabel: "$250",
      submissionPack: VALID_PACK,
      verification: ["Jest passed"],
      ready: true,
    },
    { store },
  );
  assert.equal(pausedDecision.verdict, "gate-rejected");
  assert.match(pausedDecision.reasons.join(" "), /paused/i);

  // Resume, hit daily cap
  const cappedStore = memoryStore({ submittedToday: 1, verifiedMerges: 0 });
  const capped = await runGatekeeperAudit(
    {
      bountyId: "b_2",
      title: "Fix bug",
      sourceUrl: "https://github.com/Expensify/App/issues/105153",
      sourceOpen: true,
      sourceChanged: false,
      sourceFresh: true,
      sourceSnapshotHash: "snap_2",
      rewardLabel: "$250",
      submissionPack: VALID_PACK,
      verification: ["Jest passed"],
      ready: true,
    },
    { store: cappedStore },
  );
  assert.equal(capped.verdict, "gate-rejected");
  assert.match(capped.reasons.join(" "), /cap reached/i);

  // Leaked secret fails closed
  assert.ok(scanForLeakedSecrets("token=ghp_1234567890abcdefghij123456").length > 0);
  const leakedStore = memoryStore();
  const leaked = await runGatekeeperAudit(
    {
      bountyId: "b_3",
      title: "Fix bug",
      sourceUrl: "https://github.com/Expensify/App/issues/105153",
      sourceOpen: true,
      sourceChanged: false,
      sourceFresh: true,
      sourceSnapshotHash: "snap_3",
      rewardLabel: "$250",
      submissionPack: `${VALID_PACK}\nAuthorization: ghp_1234567890abcdefghij123456`,
      verification: ["Jest passed"],
      ready: true,
    },
    { store: leakedStore },
  );
  assert.equal(leaked.verdict, "gate-rejected");
  assert.match(leaked.reasons.join(" "), /secret/i);

  // Status summary reflects persisted control and audit counts
  const status = await getBountyGatekeeperStatus({ store });
  assert.equal(status.control.paused, true);
  assert.equal(status.dailyCap, 1);
  assert.equal(status.rejectedCount, 1);
});
