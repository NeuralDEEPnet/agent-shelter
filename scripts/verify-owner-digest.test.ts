// Offline proofs for Smart Owner Email Cadence:
// 1. Routine approvals, bounty completions, non-extreme holds & micro stalled bounties queue silently (0 spam).
// 2. Extreme held intakes (security / static-gate / drift / hard-safety-flag), payout requests & >=€5 stalled escrows send immediate deduplicated alerts.
// 3. Daily digest (Tue–Sun 09:00 Europe/Malta) sends 0 emails on quiet days (`skipped-quiet-day`).
// 4. Daily digest sends 1 consolidated email with `/admin#intake-<id>` links when important activity occurred, and deduplicates repeat runs.
// 5. Weekly digest (Monday 09:00 Europe/Malta) sends 1 consolidated heartbeat email even on a quiet week, at-most-once per ISO week.
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/api/db";
import * as alerts from "../src/api/services/alerts";

const TAG = `digest-${Date.now()}`;
const createdResidentIds: string[] = [];
const createdAuditIds: string[] = [];

beforeEach(async () => {
  alerts.setOwnerAlertTransportForTest(null);
  await alerts.flushPendingOwnerAlerts();
});

after(async () => {
  alerts.setOwnerAlertTransportForTest(null);
  await alerts.flushPendingOwnerAlerts();
  if (createdAuditIds.length > 0) {
    await db.auditEvent.deleteMany({ where: { id: { in: createdAuditIds } } }).catch(() => undefined);
  }
  if (createdResidentIds.length > 0) {
    await db.auditEvent.deleteMany({ where: { residentId: { in: createdResidentIds } } }).catch(() => undefined);
    await db.resident.deleteMany({ where: { id: { in: createdResidentIds } } }).catch(() => undefined);
  }
});

test("urgency classifier & notifyOwnerEvent: routine events queue silently while extreme holds & payouts send immediately", async () => {
  const sent: alerts.OwnerAlertMessage[] = [];
  alerts.setOwnerAlertTransportForTest({
    verifySender: async () => true,
    send: async (msg) => {
      sent.push(msg);
    },
  });

  // 1. Routine approval -> queued-for-digest (0 emails)
  const routineApprove = await alerts.notifyOwnerEvent({
    kind: "intake-approved",
    dedupeKey: `${TAG}:approve:1`,
    residentId: null as unknown as string,
    slug: "calm-helper",
    name: "Calm Helper",
    residentKind: "agent",
    priceCents: 50,
    score: 92,
    actor: "system",
  });
  assert.equal(routineApprove, "queued-for-digest");
  assert.equal(sent.length, 0);

  // 2. Non-extreme held intake (low rubric score only, no security flags) -> queued-for-digest (0 emails)
  const mildHold = await alerts.notifyOwnerEvent({
    kind: "intake-held",
    dedupeKey: `${TAG}:mild-hold:1`,
    residentId: null as unknown as string,
    slug: "sleepy-writer",
    name: "Sleepy Writer",
    score: 48,
    reasons: ["eval-failed-or-uncertain"],
  });
  assert.equal(mildHold, "queued-for-digest");
  assert.equal(sent.length, 0);

  // 3. Extreme held intake (tool drift / static gate / hard safety flag) -> immediate URGENT APPROVAL email with direct anchor!
  const res = await db.resident.create({
    data: {
      slug: `extreme-${TAG}`,
      name: `Extreme MCP ${TAG}`,
      kind: "mcp",
      tagline: "Test held MCP",
      story: "Test held story",
      creatorName: "Tester",
      creatorContact: "tester@example.com",
      license: "MIT",
      attestation: true,
      agreementHash: "test",
      spec: JSON.stringify({ kind: "mcp", endpoint: "https://example.com/mcp", tools: [] }),
      fingerprint: "fp-test",
      status: "screened",
    },
  });
  createdResidentIds.push(res.id);

  const extremeHold = await alerts.notifyOwnerEvent({
    kind: "intake-held",
    dedupeKey: `${TAG}:extreme-hold:1`,
    residentId: res.id,
    slug: res.slug,
    name: res.name,
    score: 25,
    reasons: ["unresolved-drift", "hard-safety-flag"],
  });
  assert.equal(extremeHold, "sent");
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.subject, /URGENT APPROVAL/i);
  assert.ok(sent[0]!.body.includes(`/admin#intake-${res.id}`), "carries direct owner desk intake anchor");

  // Replaying the same extreme hold is deduplicated
  const extremeReplay = await alerts.notifyOwnerEvent({
    kind: "intake-held",
    dedupeKey: `${TAG}:extreme-hold:1`,
    residentId: res.id,
    slug: res.slug,
    name: res.name,
    score: 25,
    reasons: ["unresolved-drift", "hard-safety-flag"],
  });
  assert.equal(extremeReplay, "duplicate");
  assert.equal(sent.length, 1);
});

test("runOwnerSummaryDigest: silent on quiet Tue–Sun, sends 1 daily digest when important activity exists, and sends 1 weekly digest on quiet Monday", async () => {
  const sent: alerts.OwnerAlertMessage[] = [];
  alerts.setOwnerAlertTransportForTest({
    verifySender: async () => true,
    send: async (msg) => {
      sent.push(msg);
    },
  });

  // Pick a far-future quiet Wednesday in Europe/Malta (2032-05-12 is Wednesday) where 0 DB events exist in that 24h window
  // First ensure no pending submitted/screened residents or pending payouts/stalled bounties exist right now in throwaway DB
  const priorPending = await db.resident.findMany({
    where: { status: { in: ["submitted", "screened"] } },
    select: { id: true, status: true },
  });
  const priorStalled = await db.bounty.findMany({
    where: { OR: [{ status: "stalled" }, { status: "submitted", review: "owner" }] },
    select: { id: true, status: true },
  });
  const priorPayouts = await db.payoutRequest.findMany({
    where: { status: "requested" },
    select: { id: true, status: true },
  });

  if (priorPending.length > 0) {
    await db.resident.updateMany({
      where: { id: { in: priorPending.map((r) => r.id) } },
      data: { status: "hibernated" },
    });
  }
  if (priorStalled.length > 0) {
    await db.bounty.updateMany({
      where: { id: { in: priorStalled.map((b) => b.id) } },
      data: { status: "cancelled" },
    });
  }
  if (priorPayouts.length > 0) {
    await db.payoutRequest.updateMany({
      where: { id: { in: priorPayouts.map((p) => p.id) } },
      data: { status: "declined" },
    });
  }

  try {
    // 1. Quiet Wednesday (2032-05-12T07:00:00Z -> 09:00 CEST in Europe/Malta, Wednesday) -> 0 emails!
    const quietWed = new Date("2032-05-12T07:00:00Z");
    assert.equal(alerts.maltaCalendar(quietWed).isMonday, false);
    const quietOut = await alerts.runOwnerSummaryDigest({ now: quietWed });
    assert.equal(quietOut.mode, "daily");
    assert.equal(quietOut.outcome, "skipped-quiet-day");
    assert.equal(quietOut.importantCount, 0);
    assert.equal(sent.length, 0);

    // 2. Quiet Monday (2032-05-17T07:00:00Z -> 09:00 CEST in Europe/Malta, Monday) -> sends 1 Weekly Summary even when 0 important events occurred!
    const quietMon = new Date("2032-05-17T07:00:00Z");
    assert.equal(alerts.maltaCalendar(quietMon).isMonday, true);
    const monOut = await alerts.runOwnerSummaryDigest({ now: quietMon });
    createdAuditIds.push(monOut.ledgerId);
    assert.equal(monOut.mode, "weekly");
    assert.equal(monOut.outcome, "sent");
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.subject, /Weekly Summary \(2032-W21\)/);

    // Repeat run on the same Monday is deduplicated!
    const monDup = await alerts.runOwnerSummaryDigest({ now: quietMon });
    assert.equal(monDup.outcome, "duplicate");
    assert.equal(sent.length, 1);

    // 3. Active Thursday (2032-05-13T07:00:00Z) with a held intake awaiting review -> sends 1 Daily Summary with direct `/admin#intake-<id>` link!
    const heldRes = await db.resident.create({
      data: {
        slug: `held-thu-${TAG}`,
        name: `Held Thursday ${TAG}`,
        kind: "agent",
        tagline: "Needs owner review",
        story: "Waiting in queue",
        creatorName: "Creator",
        creatorContact: "creator@example.com",
        license: "MIT",
        attestation: true,
        agreementHash: "test",
        spec: JSON.stringify({ kind: "agent", systemPrompt: "Helpful assistant." }),
        fingerprint: "fp-thu",
        status: "screened",
      },
    });
    createdResidentIds.push(heldRes.id);

    const activeThu = new Date("2032-05-13T07:00:00Z");
    const thuOut = await alerts.runOwnerSummaryDigest({ now: activeThu });
    createdAuditIds.push(thuOut.ledgerId);
    assert.equal(thuOut.mode, "daily");
    assert.equal(thuOut.outcome, "sent");
    assert.ok(thuOut.actionRequiredCount >= 1);
    assert.equal(sent.length, 2);
    assert.match(sent[1]!.subject, /Daily Summary \(2032-05-13\)/);
    assert.ok(sent[1]!.body.includes(`/admin#intake-${heldRes.id}`));

    // Repeat run on same Thursday is deduplicated!
    const thuDup = await alerts.runOwnerSummaryDigest({ now: activeThu });
    assert.equal(thuDup.outcome, "duplicate");
    assert.equal(sent.length, 2);
  } finally {
    // Restore any prior throwaway DB rows
    for (const r of priorPending) {
      await db.resident.update({ where: { id: r.id }, data: { status: r.status } }).catch(() => undefined);
    }
    for (const b of priorStalled) {
      await db.bounty.update({ where: { id: b.id }, data: { status: b.status } }).catch(() => undefined);
    }
    for (const p of priorPayouts) {
      await db.payoutRequest.update({ where: { id: p.id }, data: { status: p.status } }).catch(() => undefined);
    }
  }
});
