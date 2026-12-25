import { test } from "node:test";
import assert from "node:assert/strict";
import { db } from "../src/api/db";
import { signForTest } from "../src/api/services/billing";
import {
  callerIp,
  createOnrampSession,
  handleOnrampWebhook,
  onrampHealth,
  onrampPublicConfig,
  parseOnrampRequest,
  type OnrampConfig,
} from "../src/api/services/crypto-onramp";

const EVM = "0xB00F0759DbeeF5E543Cc3E3B07A6442F5f3928a2";
const SOL = "bufoH37MTiMTNAfBS4VEZ94dCEwMsmeSijD2vZRShuV";
const cfg: OnrampConfig = {
  enabled: true,
  secretKey: "sk_test_fake",
  publishableKey: "pk_test_fake",
  webhookSecret: "whsec_onramp_test",
  maxSourceCents: 5000,
  perCallerPerDay: 2,
  perDay: 3,
};

let n = 0;
function fakeStripe(seen: { body?: string; auth?: string }[], reply: (i: number) => { status: number; body: unknown } = () => ({
  status: 200,
  body: { id: `cos_test_${++n}`, object: "crypto.onramp_session", client_secret: `cos_test_${n}_secret_x`, livemode: false, status: "initialized", transaction_details: {} },
})) {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push({ body: String(init?.body ?? ""), auth: (init?.headers as Record<string, string>)?.authorization });
    const r = reply(seen.length);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

test("health: off by default, keys must match the mode (test by default, live only with STRIPE_ONRAMP_MODE=live)", () => {
  assert.equal(onrampHealth({ ...cfg, enabled: false }).state, "off");
  assert.equal(onrampHealth({ ...cfg, secretKey: undefined }).state, "unconfigured");
  assert.equal(onrampHealth({ ...cfg, secretKey: "sk_live_x" }).state, "refused");
  assert.equal(onrampHealth({ ...cfg, secretKey: "rk_live_x" }).state, "refused");
  assert.equal(onrampHealth({ ...cfg, publishableKey: "pk_live_x" }).state, "refused");
  assert.equal(onrampHealth({ ...cfg, secretKey: "rk_test_x" }).state, "ready");
  assert.equal(onrampHealth(cfg).mode, "test");
  const liveCfg = { ...cfg, mode: "live" as const, secretKey: "sk_live_x", publishableKey: "pk_live_x" };
  const liveHealth = onrampHealth(liveCfg);
  assert.ok(liveHealth.state === "ready" && liveHealth.mode === "live");
  assert.equal(onrampHealth({ ...liveCfg, secretKey: "rk_live_x" }).state, "ready");
  assert.equal(onrampHealth({ ...liveCfg, secretKey: "sk_test_x" }).state, "refused", "live mode refuses a test secret key");
  assert.equal(onrampHealth({ ...liveCfg, publishableKey: "pk_test_x" }).state, "refused", "live mode refuses a test publishable key");
  assert.equal(onrampHealth({ ...cfg, mode: "live" }).state, "refused", "live mode with test keys is refused");
  const pub = JSON.stringify(onrampPublicConfig(cfg));
  assert.ok(!pub.includes("sk_test_fake") && !pub.includes("pk_test_fake") && !pub.includes("whsec"), "public config never echoes keys");
});

test("input: allowlisted networks/currencies, valid addresses, capped amount", () => {
  assert.equal(parseOnrampRequest({ network: "bitcoin" }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ network: "polygon", currency: "eth" }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ network: "ethereum", walletAddress: "0x123" }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ network: "solana", walletAddress: EVM }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ network: "solana", currency: "usdc", walletAddress: SOL }, cfg).ok, true);
  assert.equal(parseOnrampRequest({ amountCents: 5001 }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ amountCents: 99 }, cfg).ok, false);
  assert.equal(parseOnrampRequest({ amountCents: 12.5 }, cfg).ok, false);
  const ok = parseOnrampRequest({ amountCents: 5000 }, cfg);
  assert.ok(ok.ok && ok.value.network === "ethereum" && ok.value.currency === "usdc");
});

test("caller IP comes from edge headers and must be a real IP", () => {
  assert.equal(callerIp(new Headers({ "cf-connecting-ip": "8.8.8.8", "x-forwarded-for": "1.1.1.1" })), "8.8.8.8");
  assert.equal(callerIp(new Headers({ "x-forwarded-for": "6.6.6.6, 9.9.9.9" })), "9.9.9.9");
  assert.equal(callerIp(new Headers({ "x-real-ip": "not-an-ip" })), null);
});

test("creates a test session with the right Stripe form, stores no secret, enforces caps", async () => {
  await db.onrampSession.deleteMany();
  const seen: { body?: string; auth?: string }[] = [];
  const fetchImpl = fakeStripe(seen);
  const now = new Date("2026-12-17T12:00:00Z");

  const a = await createOnrampSession({ network: "ethereum", currency: "usdc", walletAddress: EVM, amountCents: 2000 }, { ip: "8.8.8.8", now, cfg, fetchImpl });
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(a.publishableKey, "pk_test_fake");
  assert.equal(seen[0].auth, "Bearer sk_test_fake");
  const form = new URLSearchParams(seen[0].body);
  assert.equal(form.get("customer_ip_address"), "8.8.8.8");
  assert.equal(form.get("source_currency"), "eur");
  assert.equal(form.get("source_amount"), "20.00");
  assert.equal(form.get("destination_network"), "ethereum");
  assert.deepEqual(form.getAll("destination_currencies[]"), ["usdc"]);
  assert.equal(form.get("wallet_addresses[ethereum]"), EVM);

  const row = await db.onrampSession.findUniqueOrThrow({ where: { id: a.sessionId } });
  assert.equal(row.walletHint, `…${EVM.slice(-6)}`);
  assert.ok(!JSON.stringify(row).includes("secret"), "client secret is never stored");
  assert.ok(!JSON.stringify(row).includes("8.8.8.8"), "raw IP is never stored");

  assert.ok((await createOnrampSession({}, { ip: "8.8.8.8", now, cfg, fetchImpl })).ok);
  const capped = await createOnrampSession({}, { ip: "8.8.8.8", now, cfg, fetchImpl });
  assert.ok(!capped.ok && capped.code === "caller_cap" && capped.status === 429);

  assert.ok((await createOnrampSession({}, { ip: "1.1.1.1", now, cfg, fetchImpl })).ok);
  const global = await createOnrampSession({}, { ip: "4.4.4.4", now, cfg, fetchImpl });
  assert.ok(!global.ok && global.code === "daily_cap");
  assert.equal(seen.length, 3, "capped requests never reach Stripe");

  const tomorrow = await createOnrampSession({}, { ip: "8.8.8.8", now: new Date("2026-12-18T00:00:01Z"), cfg, fetchImpl });
  assert.ok(tomorrow.ok, "caps reset at UTC midnight");
});

test("refuses a session whose mode disagrees, accepts live in live mode, and maps Stripe's onramp errors", async () => {
  await db.onrampSession.deleteMany();
  const live = await createOnrampSession({}, {
    ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], () => ({ status: 200, body: { id: "cos_live", client_secret: "cos_live_secret", livemode: true, status: "initialized" } })),
  });
  assert.ok(!live.ok && live.code === "mode_mismatch");
  assert.equal(await db.onrampSession.count(), 0);

  const liveCfg = { ...cfg, mode: "live" as const, secretKey: "sk_live_fake", publishableKey: "pk_live_fake" };
  const testInLive = await createOnrampSession({}, { ip: "8.8.8.8", cfg: liveCfg, fetchImpl: fakeStripe([]) });
  assert.ok(!testInLive.ok && testInLive.code === "mode_mismatch", "a test session is refused in live mode");
  const seen: { auth?: string }[] = [];
  const realLive = await createOnrampSession({}, {
    ip: "8.8.8.8", cfg: liveCfg, fetchImpl: fakeStripe(seen, () => ({ status: 200, body: { id: "cos_live_ok", client_secret: "cos_live_ok_secret", livemode: true, status: "initialized" } })),
  });
  assert.ok(realLive.ok && realLive.mode === "live" && realLive.publishableKey === "pk_live_fake");
  assert.equal(seen[0]?.auth, "Bearer sk_live_fake");
  assert.equal((await db.onrampSession.findUniqueOrThrow({ where: { id: "cos_live_ok" } })).livemode, true);
  await db.onrampSession.deleteMany();

  const geo = await createOnrampSession({}, {
    ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], () => ({ status: 400, body: { error: { type: "invalid_request_error", code: "crypto_onramp_unsupported_country" } } })),
  });
  assert.ok(!geo.ok && geo.status === 403 && /country/.test(geo.detail));

  const off = await createOnrampSession({}, { ip: "8.8.8.8", cfg: { ...cfg, enabled: false }, fetchImpl: fakeStripe([]) });
  assert.ok(!off.ok && off.status === 503 && off.code === "off");
});

test("webhook: signature required, status followed, replays and live events ignored", async () => {
  await db.onrampSession.deleteMany();
  const created = await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([]) });
  assert.ok(created.ok);
  const body = JSON.stringify({
    id: `evt_onramp_${Date.now()}`,
    type: "crypto.onramp_session.updated",
    livemode: false,
    data: { object: { id: created.sessionId, object: "crypto.onramp_session", livemode: false, status: "fulfillment_complete", transaction_details: { destination_amount: "19.40", source_amount: "20.00" } } },
  });
  assert.equal((await handleOnrampWebhook(body, "t=1,v1=00", { cfg })).status, 400);
  assert.equal((await handleOnrampWebhook(body, signForTest(body, "whsec_wrong"), { cfg })).status, 400);
  assert.equal((await handleOnrampWebhook(body, signForTest(body, cfg.webhookSecret!), { cfg: { ...cfg, webhookSecret: undefined } })).status, 503);

  const applied = await handleOnrampWebhook(body, signForTest(body, cfg.webhookSecret!), { cfg });
  assert.equal(applied.outcome, "applied");
  const row = await db.onrampSession.findUniqueOrThrow({ where: { id: created.sessionId } });
  assert.equal(row.status, "fulfillment_complete");
  assert.equal(row.destinationAmount, "19.40");
  assert.equal((await handleOnrampWebhook(body, signForTest(body, cfg.webhookSecret!), { cfg })).outcome, "duplicate");

  const liveBody = JSON.stringify({ id: `evt_live_${Date.now()}`, type: "crypto.onramp_session.updated", livemode: true, data: { object: { id: created.sessionId, status: "rejected", livemode: true } } });
  assert.equal((await handleOnrampWebhook(liveBody, signForTest(liveBody, cfg.webhookSecret!), { cfg })).outcome, "ignored");
  assert.equal((await db.onrampSession.findUniqueOrThrow({ where: { id: created.sessionId } })).status, "fulfillment_complete");

  // In live mode the same rule runs the other way: live events apply, test events are ignored.
  const liveCfg = { ...cfg, mode: "live" as const, secretKey: "sk_live_fake", publishableKey: "pk_live_fake" };
  const liveSession = await createOnrampSession({}, {
    ip: "9.9.9.9", cfg: liveCfg, fetchImpl: fakeStripe([], () => ({ status: 200, body: { id: `cos_live_${Date.now()}`, client_secret: "x_secret", livemode: true, status: "initialized" } })),
  });
  assert.ok(liveSession.ok);
  const testEvt = JSON.stringify({ id: `evt_t_${Date.now()}`, type: "crypto.onramp_session.updated", livemode: false, data: { object: { id: liveSession.sessionId, status: "rejected", livemode: false } } });
  assert.equal((await handleOnrampWebhook(testEvt, signForTest(testEvt, cfg.webhookSecret!), { cfg: liveCfg })).outcome, "ignored");
  const liveEvt = JSON.stringify({ id: `evt_l_${Date.now()}`, type: "crypto.onramp_session.updated", livemode: true, data: { object: { id: liveSession.sessionId, status: "fulfillment_complete", livemode: true } } });
  assert.equal((await handleOnrampWebhook(liveEvt, signForTest(liveEvt, cfg.webhookSecret!), { cfg: liveCfg })).outcome, "applied");
});

test("HTTP doors: config is key-free, session is off by default with no-store, webhook rejects unsigned", async () => {
  const { onrampRoutes } = await import("../src/api/onramp");
  const app = onrampRoutes();
  const conf = await app.request("/api/onramp/config");
  assert.equal(conf.status, 200);
  const body = (await conf.json()) as { state: string; networks: unknown[] };
  assert.equal(body.state, "off");
  assert.ok(body.networks.length >= 3);
  const sess = await app.request("/api/onramp/session", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(sess.status, 503);
  assert.equal(sess.headers.get("cache-control"), "no-store");
  const bad = await app.request("/api/onramp/session", { method: "POST", body: "not json" });
  assert.equal(bad.status, 400);
  const hook = await app.request("/api/onramp/webhook", { method: "POST", body: "{}" });
  assert.equal(hook.status, 503, "no webhook secret configured → refused");
});

test("owner notes: a mode mismatch and Stripe switching the onramp off send one urgent email each; the digest counts onramp sessions", async () => {
  const alerts = await import("../src/api/services/alerts");
  const sent: { subject: string; body: string }[] = [];
  alerts.setOwnerAlertTransportForTest({ verifySender: async () => true, send: async (m) => { sent.push(m); } });
  try {
    await db.onrampSession.deleteMany();
    const liveReply = () => ({ status: 200, body: { id: "cos_live_alert", client_secret: "cos_live_alert_secret", livemode: true, status: "initialized" } });
    await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], liveReply) });
    await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], liveReply) });
    const disabled = () => ({ status: 400, body: { error: { code: "crypto_onramp_disabled" } } });
    await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], disabled) });
    await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], disabled) });
    await alerts.flushPendingOwnerAlerts();
    assert.equal(sent.length, 2, "one email per anomaly, duplicates suppressed");
    assert.ok(sent.some((m) => /URGENT.*onramp mode mismatch session/.test(m.subject) && /cos_live_alert/.test(m.body)));
    assert.ok(sent.some((m) => /stripe disabled/.test(m.subject)));
    assert.ok(sent.every((m) => !m.body.includes("secret")), "no client secret in mail");

    const ok = await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([]) });
    assert.ok(ok.ok);
    await db.onrampSession.update({ where: { id: ok.sessionId }, data: { status: "fulfillment_complete", finishedAt: new Date() } });
    const preview = await alerts.previewOwnerSummaryDigest();
    assert.equal(preview.counts.onrampOpened, 1);
    assert.equal(preview.counts.onrampCompleted, 1);
    assert.match(preview.body, /Crypto onramp \(Stripe test mode\): 1 opened · 1 delivered · 0 rejected/);
  } finally {
    alerts.setOwnerAlertTransportForTest(null);
  }
});

test("MCP crypto_onramp_link builds a pre-filled /onramp link for a person, mints nothing, refuses bad input", async () => {
  const { machineRoutes } = await import("../src/api/machine");
  const app = machineRoutes({ enqueueScreen: () => { throw new Error("unexpected mutation"); } });
  const before = await db.onrampSession.count();
  const call = async (args: Record<string, unknown>) => {
    const res = await app.fetch(new Request("https://shelter.test/api/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "crypto_onramp_link", arguments: args } }) }));
    return ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
  };
  const good = await call({ network: "solana", currency: "usdc", walletAddress: SOL, amountEur: 20 });
  assert.ok(!good.isError, good.content[0].text);
  const out = JSON.parse(good.content[0].text) as { url: string; state: string };
  const url = new URL(out.url);
  assert.equal(url.pathname, "/onramp");
  assert.equal(url.searchParams.get("network"), "solana");
  assert.equal(url.searchParams.get("wallet"), SOL);
  assert.equal(url.searchParams.get("eur"), "20");
  assert.equal(out.state, "off");
  assert.equal(await db.onrampSession.count(), before, "no session is minted by the tool");
  const bad = await call({ network: "polygon", currency: "sol" });
  assert.ok(bad.isError);
  const tooMuch = await call({ amountEur: 900 });
  assert.ok(tooMuch.isError, "suggested amount above the shelter cap is refused");
});

test("webhook order: a late earlier status never undoes a terminal one; outcomes count by when they finished", async () => {
  await db.onrampSession.deleteMany();
  const created = await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([]) });
  assert.ok(created.ok);
  const send = (status: string) => {
    const body = JSON.stringify({ id: `evt_${status}_${Date.now()}_${Math.random()}`, type: "crypto.onramp_session.updated", livemode: false, data: { object: { id: created.sessionId, livemode: false, status } } });
    return handleOnrampWebhook(body, signForTest(body, cfg.webhookSecret!), { cfg });
  };
  assert.equal((await send("requires_payment")).outcome, "applied");
  assert.equal((await send("fulfillment_complete")).outcome, "applied");
  assert.equal((await send("fulfillment_processing")).outcome, "ignored", "late processing after complete");
  assert.equal((await send("rejected")).outcome, "ignored", "one terminal state never replaces another");
  assert.equal((await send("something_new")).outcome, "ignored");
  const row = await db.onrampSession.findUniqueOrThrow({ where: { id: created.sessionId } });
  assert.equal(row.status, "fulfillment_complete");
  assert.ok(row.finishedAt);

  // Opened two days before the digest, finished an hour before it. A daily digest counts it as
  // delivered, not as opened; Monday's weekly digest looks back seven days and counts both.
  // Fixed instants (noon UTC, the same weekday in Malta) keep the result the same whatever
  // day the suite runs on.
  const alerts = await import("../src/api/services/alerts");
  const digestAt = async (now: Date) => {
    await db.onrampSession.update({
      where: { id: created.sessionId },
      data: { createdAt: new Date(now.getTime() - 2 * 86_400_000), finishedAt: new Date(now.getTime() - 3_600_000) },
    });
    return alerts.previewOwnerSummaryDigest(now);
  };
  const daily = await digestAt(new Date("2026-12-16T12:00:00Z")); // a Wednesday
  assert.equal(daily.mode, "daily");
  assert.equal(daily.counts.onrampOpened, 0);
  assert.equal(daily.counts.onrampCompleted, 1);
  const weekly = await digestAt(new Date("2026-12-21T12:00:00Z")); // a Monday
  assert.equal(weekly.mode, "weekly");
  assert.equal(weekly.counts.onrampOpened, 1, "the weekly digest counts an opening from two days back");
  assert.equal(weekly.counts.onrampCompleted, 1);
});

test("parallel requests can't beat the caps; a failed Stripe call releases its reserved slot", async () => {
  await db.onrampSession.deleteMany();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const seen: { body?: string }[] = [];
  const slowStripe = (async (...a: Parameters<typeof fetch>) => { await gate; return fakeStripe(seen)(...a); }) as typeof fetch;
  const runs = Array.from({ length: 6 }, () => createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: slowStripe }));
  await new Promise((r) => setTimeout(r, 50));
  release();
  const results = await Promise.all(runs);
  assert.equal(results.filter((r) => r.ok).length, cfg.perCallerPerDay, "exactly the per-caller cap succeeds");
  assert.equal(seen.length, cfg.perCallerPerDay, "capped requests never reach Stripe");
  assert.equal(await db.onrampSession.count({ where: { status: "reserving" } }), 0);

  await db.onrampSession.deleteMany();
  const fail = await createOnrampSession({}, { ip: "8.8.8.8", cfg, fetchImpl: fakeStripe([], () => ({ status: 500, body: { error: { code: "api_error" } } })) });
  assert.ok(!fail.ok);
  assert.equal(await db.onrampSession.count(), 0, "failed call holds no slot");
});
