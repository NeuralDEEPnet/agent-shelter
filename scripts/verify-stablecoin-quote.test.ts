import { test } from "node:test";
import assert from "node:assert/strict";
import { atomicToAmount, quoteUsdc, stablecoinConfig, type EurUsdRate } from "../src/lib/stablecoin-quote";
import { clearFxRateCache, eurUsdRate, parseEcbDaily } from "../src/api/services/fx-rate";

const rate: EurUsdRate = { rate: "1.0704", asOf: "2026-12-18", source: "ECB euro reference rate" };
const friday = new Date("2026-12-18T17:00:00Z");

test("quotes EUR prices in USDC with the spread, rounded up to the next USDC cent", () => {
  const cases: Array<[number, number, string]> = [
    // eurCents, spreadBps, expected USDC
    [50, 100, "0.55"], // 0.50 × 1.0704 × 1.01 = 0.540552 → 0.55
    [100, 100, "1.09"], // 1.081104 → 1.09
    [1000, 100, "10.82"], // 10.81104 → 10.82
    [1000, 0, "10.71"], // 10.704 → 10.71
    [1, 0, "0.02"], // 0.010704 → 0.02
    [25, 100, "0.28"], // 0.270276 → 0.28
  ];
  for (const [eurCents, spreadBps, expected] of cases) {
    const quote = quoteUsdc({ eurCents, rate, now: friday, spreadBps });
    assert.equal(quote.ok, true, `${eurCents}c`);
    if (!quote.ok) continue;
    assert.equal(quote.amount, expected, `${eurCents}c at ${spreadBps} bps`);
    assert.equal(quote.atomic % 10_000n, 0n, "whole USDC cents");
    assert.equal(quote.eurCents, eurCents);
  }
});

test("a quote never collects less than the EUR price at the published rate", () => {
  for (let eurCents = 1; eurCents <= 5000; eurCents += 7) {
    const quote = quoteUsdc({ eurCents, rate, now: friday, spreadBps: 0 });
    assert.ok(quote.ok);
    if (!quote.ok) continue;
    const exactMicro = (eurCents * 1.0704 * 1_000_000) / 100;
    assert.ok(Number(quote.atomic) >= Math.floor(exactMicro), `${eurCents}c`);
    assert.ok(Number(quote.atomic) - exactMicro < 10_000, `${eurCents}c overcharges by under one USDC cent`);
  }
});

test("quote carries rate provenance and a five-minute expiry", () => {
  const quote = quoteUsdc({ eurCents: 1000, rate, now: friday });
  assert.ok(quote.ok);
  if (!quote.ok) return;
  assert.equal(quote.rate, "1.0704");
  assert.equal(quote.rateAsOf, "2026-12-18");
  assert.equal(quote.rateSource, "ECB euro reference rate");
  assert.equal(quote.spreadBps, 100);
  assert.equal(quote.expiresAt, "2026-12-18T17:05:00.000Z");
});

test("refuses stale, broken or out-of-range rates and bad amounts instead of guessing", () => {
  // Christmas: rate from Wed 23 Dec still usable on Sun 27 Dec, not on Tue 29 Dec.
  const xmasRate = { ...rate, asOf: "2026-12-23" };
  assert.equal(quoteUsdc({ eurCents: 50, rate: xmasRate, now: new Date("2026-12-27T12:00:00Z") }).ok, true);
  const stale = quoteUsdc({ eurCents: 50, rate: xmasRate, now: new Date("2026-12-29T12:00:00Z") });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "stale_rate");

  for (const bad of ["abc", "", "3.5", "0.1", "1.07041234", "-1.07"]) {
    const result = quoteUsdc({ eurCents: 50, rate: { ...rate, rate: bad }, now: friday });
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.equal(result.reason, "bad_rate", bad);
  }
  for (const cents of [0, -50, 1.5, Number.NaN]) {
    const result = quoteUsdc({ eurCents: cents, rate, now: friday });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "bad_amount");
  }
  const spread = quoteUsdc({ eurCents: 50, rate, now: friday, spreadBps: 5000 });
  assert.equal(spread.ok, false);
});

test("atomicToAmount formats USDC base units", () => {
  assert.equal(atomicToAmount(550_000n), "0.55");
  assert.equal(atomicToAmount(10_000_000n), "10.00");
  assert.equal(atomicToAmount(1_234_567n), "1.234567");
  assert.equal(atomicToAmount(0n), "0.00");
});

test("the rail stays off unless switched on; Stripe settlement by default, wallet needs an address", () => {
  const wallet = "0x" + "a".repeat(40);
  assert.equal(stablecoinConfig({}).state, "off");
  assert.equal(stablecoinConfig({ STABLECOIN_RAIL: "on", STABLECOIN_NETWORK: "ethereum" }).state, "off");
  assert.equal(stablecoinConfig({ STABLECOIN_RAIL: "on", STABLECOIN_SPREAD_BPS: "x" }).state, "off");
  assert.equal(stablecoinConfig({ STABLECOIN_RAIL: "on", STABLECOIN_SETTLEMENT: "bank" }).state, "off");
  assert.equal(stablecoinConfig({ STABLECOIN_RAIL: "on", STABLECOIN_SETTLEMENT: "wallet" }).state, "off", "wallet without address");
  assert.equal(stablecoinConfig({ STABLECOIN_RAIL: "on", STABLECOIN_SETTLEMENT: "wallet", STABLECOIN_RECIPIENT: "0x123" }).state, "off");

  const stripe = stablecoinConfig({ STABLECOIN_RAIL: "on" });
  assert.equal(stripe.state, "on");
  if (stripe.state === "on") {
    assert.equal(stripe.settlement, "stripe");
    assert.equal(stripe.recipient, null, "Stripe supplies the deposit address");
    assert.equal(stripe.network, "base-sepolia", "testnet by default");
    assert.equal(stripe.livemode, false);
    assert.equal(stripe.spreadBps, 100);
  }
  const live = stablecoinConfig({ STABLECOIN_RAIL: "ON", STABLECOIN_SETTLEMENT: "wallet", STABLECOIN_RECIPIENT: wallet, STABLECOIN_NETWORK: "base", STABLECOIN_SPREAD_BPS: "50" });
  assert.equal(live.state, "on");
  if (live.state === "on") {
    assert.equal(live.settlement, "wallet");
    assert.equal(live.recipient, wallet);
    assert.equal(live.livemode, true);
    assert.equal(live.spreadBps, 50);
  }
});

const ecbXml = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube>
    <Cube time='2026-12-18'>
      <Cube currency='USD' rate='1.0704'/>
      <Cube currency='JPY' rate='172.87'/>
    </Cube>
  </Cube>
</gesmes:Envelope>`;

test("parses the ECB daily feed and keeps the last good rate when the feed fails", async () => {
  assert.deepEqual(parseEcbDaily(ecbXml), rate);
  assert.equal(parseEcbDaily("<html>maintenance</html>"), null);

  clearFxRateCache();
  let calls = 0;
  const ok = async () => { calls += 1; return { ok: true, status: 200, text: async () => ecbXml }; };
  const down = async () => { calls += 1; throw new Error("network down"); };

  assert.equal(await eurUsdRate({ fetcher: down, now: 0 }), null, "nothing cached yet");
  assert.deepEqual(await eurUsdRate({ fetcher: ok, now: 1 }), rate);
  const before = calls;
  assert.deepEqual(await eurUsdRate({ fetcher: ok, now: 1000 }), rate, "served from cache");
  assert.equal(calls, before, "no refetch inside the hour");
  assert.deepEqual(await eurUsdRate({ fetcher: down, now: 2 * 3_600_000 }), rate, "last good rate on failure");
  clearFxRateCache();
});
