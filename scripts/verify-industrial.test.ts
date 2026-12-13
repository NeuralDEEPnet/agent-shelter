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
  const operations: string[] = [];
  let failBuild = true;
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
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
    async (operation, args) => {
      operations.push(operation);
      if (operation === "brief") {
        assert.match(String(args.prompt), /84.8 x 59.8 x 30.4/);
        return { enhancedPrompt: "White PETG, satin finish" };
      }
      if (failBuild) throw Error("Unavailable");
      started.resolve();
      await resume.promise;
      return {
        valid: true,
        syntaxValid: true,
        buildValidation: {
          state: "passed",
          printCheckSummary: { closed: true, minWallMm: 2.368 },
        },
        measuredGeometry: {
          bodyCount: 1,
          sizeMm: [84.8, 59.8, 30.4],
          volumeMm3: 29793.893,
          effectiveParams: args.parameters,
        },
      };
    },
  );
  const rpc = async (name: string, args = {}, t = token) => {
    const result = await industrialMcp(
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
    assert.ok(result);
    const payload = "error" in result ? result.error : result.result;
    assert.ok(payload && typeof payload === "object");
    const value = "structuredContent" in payload ? payload.structuredContent : payload;
    assert.ok(value && typeof value === "object");
    return value as Record<string, unknown>;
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
  const job = {
    requestKey: randomUUID(),
    coreMm: [80, 55, 28],
    profile: "marine",
    printerMm: [180, 180, 180],
    bayMm: [83, 60, 31],
    preset: "ren",
  };
  assert.equal(
    (await rpc("industrial_enclosure", { ...job, code: "invalid" })).code,
    -32602,
  );
  assert.equal(
    (await rpc("industrial_enclosure", job)).error,
    "provider_failed",
  );
  assert.equal((await rpc("industrial_usage")).used, 0);
  failBuild = false;
  const pending = rpc("industrial_enclosure", job);
  await started.promise;
  assert.equal(
    (await rpc("industrial_enclosure", job)).error,
    "in_progress_retry_same_key",
  );
  resume.resolve();
  const report = await pending;
  assert.equal(report.bayFits, false);
  assert.equal(report.printerFits, true);
  assert.equal((report.designBrief as Record<string, unknown>).enhancedPrompt, "White PETG, satin finish");
  assert.deepEqual(await rpc("industrial_enclosure", job), report);
  assert.deepEqual(operations, ["cad", "cad", "brief"]);
  assert.equal((await rpc("industrial_usage")).used, 1);
  await db.$disconnect();
});

test("owner-approved test enrollment never grants access from a checkout URL alone", async () => {
  const token = randomUUID(),
    reader = randomUUID();
  const digest = (v: string) => createHash("sha256").update(v).digest("hex");
  const customer = "cus_trial",
    price = "price_trial",
    subscription = "sub_trial";
  const binding = { customer, price };
  const now = Math.floor(Date.now() / 1000);
  const period = { start: now - 50, end: now + 600 };
  const terms = { sku: "NDN3DJMAKERM", monthlyEurCents: 1900 };
  let active = false,
    priceAmount = 1800,
    paid = false,
    invoicePaid = false;
  const keys: string[] = [];
  const session = {
    id: "cs_test_abc",
    customer,
    mode: "subscription",
    livemode: false,
    amount_total: 1900,
    currency: "eur",
    client_reference_id: "",
    url: "https://checkout.stripe.com/c/pay/cs_test_abc",
  };
  const app = industrialRoutes(
    {
      key: "rk_test_example",
      returnUrl: "https://example.org/done",
      agents: {
        [digest(token)]: { ...binding, allowCheckout: true },
        [digest(reader)]: binding,
      },
    },
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/prices/" + price)
        return Response.json({
          id: price,
          livemode: false,
          active: true,
          currency: "eur",
          unit_amount: priceAmount,
          recurring: {
            interval: "month",
            interval_count: 1,
            usage_type: "licensed",
          },
        });
      if (path === "/v1/subscriptions")
        return Response.json({
          has_more: false,
          data: active ? [{ status: "active" }] : [],
        });
      if (path === "/v1/checkout/sessions") {
        const body = new URLSearchParams(String(init?.body));
        assert.equal(body.get("line_items[0][price]"), price);
        assert.equal(body.get("customer"), customer);
        session.client_reference_id = body.get("client_reference_id")!;
        keys.push(new Headers(init?.headers).get("idempotency-key")!);
        if (keys.length === 1) throw Error("Lost response");
      }
      if (path.startsWith("/v1/checkout/sessions"))
        return Response.json({
          ...session,
          status: paid ? "complete" : "open",
          payment_status: paid ? "paid" : "unpaid",
          subscription: paid ? subscription : null,
        });
      if (path === "/v1/subscriptions/" + subscription)
        return Response.json({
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
            status: invoicePaid ? "paid" : "open",
            customer,
            subscription,
            currency: "eur",
            amount_paid: 1900,
            lines: {
              data: [{ period, price: { id: price }, proration: false }],
            },
          },
        });
      throw Error("Unexpected request");
    },
  );
  const rpc = async (name: string, args = {}, t = token) => {
    const result = await industrialMcp(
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
    assert.ok(result);
    const payload = "error" in result ? result.error : result.result;
    assert.ok(payload && typeof payload === "object");
    const value = "structuredContent" in payload ? payload.structuredContent : payload;
    assert.ok(value && typeof value === "object");
    return value as Record<string, unknown>;
  };
  const checkout = () => rpc("industrial_checkout", terms);
  const usage = () => rpc("industrial_usage", {}, reader);
  assert.equal((await usage()).state, "not_started");
  assert.equal(
    (await rpc("industrial_checkout", terms, reader)).error,
    "checkout_disabled",
  );
  assert.equal(
    (await rpc("industrial_checkout", { ...terms, monthlyEurCents: 1 })).error,
    "terms_mismatch",
  );
  assert.equal((await checkout()).error, "checkout_unavailable");
  priceAmount = 1900;
  active = true;
  assert.equal((await checkout()).state, "already_subscribed");
  assert.equal(keys.length, 0);
  active = false;
  assert.equal((await checkout()).error, "checkout_unavailable");
  assert.equal((await checkout()).checkoutUrl, session.url);
  assert.equal((await checkout()).state, "owner_approval_required");
  assert.equal(keys.length, 2);
  assert.ok(keys[0] && keys[0] === keys[1]);
  assert.equal((await usage()).error, "paid_period_required");
  session.url = "https://checkout.stripe.com.example.org/c/pay/cs_test_abc";
  assert.equal((await checkout()).error, "checkout_unavailable");
  paid = true;
  assert.equal((await usage()).error, "paid_period_required");
  invoicePaid = true;
  assert.equal((await usage()).remaining, 100);
  session.customer = "cus_other";
  assert.equal((await usage()).error, "checkout_unavailable");
  await db.$disconnect();
});
