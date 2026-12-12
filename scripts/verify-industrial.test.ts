import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { industrialRoutes } from "../src/api/industrial";
import { db } from "../src/api/db";

test("industrial sandbox checks Stripe state and shares one atomic quota", async () => {
  const now = Math.floor(Date.now() / 1000);
  const period = { start: now - 600, end: now + 600 };
  const binding = {
    customer: "cus_sandbox",
    subscription: "sub_industrial",
    price: "price_maker",
  };
  const { customer, subscription, price } = binding;
  const record = {
    customer,
    id: subscription,
    status: "active",
    livemode: false,
    current_period_start: period.start,
    current_period_end: period.end,
    cancel_at_period_end: false,
    items: {
      has_more: false,
      data: [
        {
          quantity: 1,
          price: {
            id: price,
            currency: "eur",
            unit_amount: 1900,
            recurring: { interval: "month", interval_count: 1 },
          },
        },
      ],
    },
    latest_invoice: {
      status: "paid",
      customer,
      subscription,
      currency: "eur",
      amount_paid: 1900,
      lines: { data: [{ period, price: { id: price }, proration: false }] },
    },
  };
  const tokens = [randomUUID(), randomUUID()];
  const agents = Object.fromEntries(
    tokens.map((t) => [createHash("sha256").update(t).digest("hex"), binding]),
  );
  const app = industrialRoutes({ key: "rk_test_example", agents }, async () =>
    Response.json(record),
  );
  const headers = { authorization: "Bearer " + tokens[0] };
  const fit = (key: string, x = 181, t = tokens[0]) =>
    app.request("/fit", {
      method: "POST",
      headers: {
        authorization: "Bearer " + t,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ partMm: [x, 50, 45], printerMm: [180, 180, 180] }),
    });
  assert.equal(
    (
      await industrialRoutes({ key: "sk_live_invalid", agents }).request(
        "/usage",
        { headers },
      )
    ).status,
    503,
  );
  assert.equal((await app.request("/usage")).status, 401);
  const key = randomUUID();
  record.livemode = true;
  assert.equal((await fit(key)).status, 402);
  record.livemode = false;
  record.latest_invoice.status = "open";
  assert.equal((await fit(key)).status, 402);
  record.latest_invoice.status = "paid";
  assert.equal((await fit(key, -1)).status, 400);
  const first = await fit(key);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).fits, false);
  assert.equal((await fit(key, 150)).status, 409);
  assert.equal((await fit(key)).status, 200);
  const usage = async () =>
    (await (await app.request("/usage", { headers })).json()).used;
  assert.equal(await usage(), 1);
  for (let i = 1; i < 99; i++)
    assert.equal((await fit(randomUUID(), 150, tokens[1])).status, 200);
  const results = await Promise.all([fit(randomUUID()), fit(randomUUID())]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 429]);
  assert.equal((await fit(key)).status, 200);
  assert.equal(await usage(), 100);
  record.status = "canceled";
  assert.equal((await fit(key)).status, 402);
  await db.$disconnect();
});

import { industrialMcp } from "../src/api/industrialMcp";
import { profiles } from "../src/api/industrialProfiles";

test("private MCP tools enforce profile permissions, renewal and tenant boundaries", async () => {
  const now = Math.floor(Date.now() / 1000);
  let start = now - 300,
    end = now + 300,
    offline = false;
  const token = randomUUID(),
    other = randomUUID(),
    limited = randomUUID();
  const digest = (v: string) => createHash("sha256").update(v).digest("hex");
  const binding = {
    customer: "cus_A",
    subscription: "sub_A",
    price: "price_test",
  };
  const app = industrialRoutes(
    {
      key: "rk_test_example",
      agents: {
        [digest(token)]: binding,
        [digest(limited)]: { ...binding, profiles: ["marine"] },
        [digest(other)]: {
          ...binding,
          customer: "cus_B",
          subscription: "sub_B",
        },
      },
    },
    async (url) => {
      if (offline) throw Error("provider down");
      const b = String(url).includes("sub_B?");
      const customer = b ? "cus_B" : "cus_A",
        subscription = b ? "sub_B" : "sub_A";
      return Response.json({
        customer,
        id: subscription,
        status: "active",
        livemode: false,
        current_period_start: start,
        current_period_end: end,
        cancel_at_period_end: true,
        items: {
          has_more: false,
          data: [
            {
              quantity: 1,
              price: {
                id: binding.price,
                currency: "eur",
                unit_amount: 1900,
                recurring: { interval: "month", interval_count: 1 },
              },
            },
          ],
        },
        latest_invoice: {
          status: "paid",
          customer,
          subscription,
          currency: "eur",
          amount_paid: 1900,
          lines: {
            data: [
              {
                period: { start, end },
                price: { id: binding.price },
                proration: false,
              },
            ],
          },
        },
      });
    },
  );
  const rpc = async (name: string, args = {}, t = token) => {
    const result: any = await industrialMcp(
      (req) => app.fetch(req),
      t,
    )(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    assert.ok(!JSON.stringify(result).includes(t));
    return result.result?.structuredContent ?? result.error;
  };
  const fit = {
    partMm: [100, 80, 40],
    printerMm: [180, 180, 180],
    bayMm: [103, 84, 44],
    marginPerSideMm: [2, 2, 2],
    requestKey: randomUUID(),
    profile: "marine",
  };
  assert.equal(
    (await rpc("industrial_usage", {}, randomUUID())).error,
    "unauthorized",
  );
  assert.equal((await rpc("industrial_fit", { ...fit, token })).code, -32602);
  assert.equal(
    (await rpc("industrial_fit", { ...fit, profile: "robotics" }, limited))
      .error,
    "profile_denied",
  );
  for (const profile of Object.keys(profiles)) {
    const args = {
      ...fit,
      profile,
      requestKey: profile === "marine" ? fit.requestKey : randomUUID(),
    };
    const result = await rpc("industrial_fit", args);
    assert.equal(result.profile, profile);
    assert.equal(result.printerFits, true);
    assert.equal(result.bayFits, false);
    assert.deepEqual(result.bayClearanceMm, [-1, 0, 0]);
  }
  assert.equal((await rpc("industrial_fit", fit, limited)).fits, false);
  assert.equal((await rpc("industrial_usage")).used, 5);
  assert.equal((await rpc("industrial_usage", {}, other)).used, 0);
  assert.equal(
    (await rpc("industrial_fit", { ...fit, partMm: [10, 10, 10] }, other)).fits,
    true,
  );
  offline = true;
  assert.equal((await rpc("industrial_fit", fit)).error, "billing_unavailable");
  offline = false;
  end = now - 1;
  assert.equal((await rpc("industrial_usage")).error, "paid_period_required");
  start = now - 1;
  end = now + 500;
  assert.equal((await rpc("industrial_usage")).remaining, 100);
  assert.equal((await rpc("industrial_fit", fit)).fits, false);
  assert.equal((await rpc("industrial_usage")).used, 0);
  await db.$disconnect();
});
