import { test } from "node:test";
import assert from "node:assert/strict";
import { Mppx as ClientMppx, stripe as clientStripe } from "mppx/client";
import { assets as evmAssets, evm as clientEvm } from "mppx/evm/client";
import { privateKeyToAccount } from "viem/accounts";
import {
  assertMachinePrices,
  centsToAmount,
  createChallengeLimiter,
  createMachinePayments,
  hashToken,
  mintToken,
  resolveMppConfig,
  STRIPE_CRYPTO_PREVIEW_VERSION,
  type EurUsdRate,
  type MachineProduct,
  type PaymentRecord,
  type PaymentStore,
  type StablecoinFacilitator,
  type StripeLikeClient,
} from "../src/index.ts";

// ─── helpers ──────────────────────────────────────────────────────────────────

function fakeStripe(sequence: () => { id: string; replayed?: boolean }): StripeLikeClient & {
  calls: unknown[];
} {
  const calls: unknown[] = [];
  return {
    calls,
    paymentIntents: {
      create: async (params, options) => {
        calls.push({ params, options });
        const next = sequence();
        const headers: Record<string, string> = next.replayed
          ? { "idempotent-replayed": "true" }
          : {};
        return { id: next.id, status: "succeeded", lastResponse: { headers } };
      },
    },
  };
}

function memoryStore(): PaymentStore & { rows: PaymentRecord[] } {
  const rows: PaymentRecord[] = [];
  return {
    rows,
    async record(payment) {
      if (rows.some((r) => r.reference === payment.reference)) return "duplicate";
      rows.push(payment);
      return "created";
    },
  };
}

const LIVE_ENV = {
  STRIPE_RESTRICTED_KEY: "rk_live_unitkey_000000000000000000000",
  STRIPE_PROFILE_ID: "profile_unit_test",
};

const IMAGE: MachineProduct = {
  id: "image_1",
  amountCents: 50,
  description: "One render",
};

/** Drives the real mppx client against an in-process handler. */
function agent(serve: (req: Request) => Promise<Response>, spt = "spt_test_1") {
  return ClientMppx.create({
    methods: [
      clientStripe.charge({
        paymentMethod: "pm_card_visa",
        createToken: async () => spt,
      }),
    ],
    fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
      serve(input instanceof Request ? input : new Request(input, init)),
  });
}

// ─── config ───────────────────────────────────────────────────────────────────

test("config: unset → unconfigured with a reason, never a guess", () => {
  const c = resolveMppConfig({});
  assert.equal(c.configured, false);
  if (!c.configured) assert.match(c.reason, /not set/);
});

test("config: a full secret key is refused", () => {
  const c = resolveMppConfig({
    STRIPE_RESTRICTED_KEY: "sk_live_abc",
    STRIPE_PROFILE_ID: "profile_x",
  });
  assert.equal(c.configured, false);
  if (!c.configured) assert.match(c.reason, /restricted key/);
});

test("config: live wins over sandbox unless MPP_MODE says otherwise", () => {
  const both = {
    ...LIVE_ENV,
    STRIPE_SANDBOX_KEY: "rk_test_sandbox_key",
    STRIPE_SANDBOX_PROFILE_ID: "profile_test_x",
  };
  const auto = resolveMppConfig(both);
  assert.equal(auto.configured && auto.mode, "live");
  assert.equal(auto.configured && auto.livemode, true);
  const sandbox = resolveMppConfig({ ...both, MPP_MODE: "sandbox" });
  assert.equal(sandbox.configured && sandbox.mode, "sandbox");
  assert.equal(sandbox.configured && sandbox.livemode, false);
  const onlySandbox = resolveMppConfig({
    STRIPE_SANDBOX_KEY: "rk_test_sandbox_key",
    STRIPE_SANDBOX_PROFILE_ID: "profile_test_x",
  });
  assert.equal(onlySandbox.configured && onlySandbox.mode, "sandbox");
});

// ─── prices ───────────────────────────────────────────────────────────────────

test("prices: below the 50c card floor fails at load, formatting is exact", () => {
  assert.throws(() =>
    assertMachinePrices({ bad: { id: "bad", amountCents: 5, description: "x" } }),
  );
  assert.throws(() =>
    assertMachinePrices({ bad: { id: "bad", amountCents: 50.5, description: "x" } }),
  );
  assert.doesNotThrow(() => assertMachinePrices({ ok: IMAGE }));
  assert.equal(centsToAmount(50), "0.50");
  assert.equal(centsToAmount(150), "1.50");
  assert.equal(centsToAmount(1200), "12.00");
});

// ─── lifecycle ────────────────────────────────────────────────────────────────

test("unconfigured: charge() answers 503 problem+json and never touches Stripe", async () => {
  const store = memoryStore();
  const mp = createMachinePayments({
    config: resolveMppConfig({}),
    realm: "test.local",
    store,
  });
  assert.equal(mp.configured, false);
  assert.equal(mp.health().state, "unconfigured");
  const out = await mp.charge(
    { product: IMAGE, scope: "/api/mpp/generate" },
    new Request("http://t/api/mpp/generate", { method: "POST", body: "{}" }),
  );
  assert.equal(out.kind, "unconfigured");
  if (out.kind === "unconfigured") {
    assert.equal(out.response.status, 503);
    assert.equal(
      out.response.headers.get("content-type"),
      "application/problem+json",
    );
  }
  assert.equal(store.rows.length, 0);
});

test("lifecycle: unpaid → 402 challenge; paid → PaymentIntent created, receipt returned, store has one row", async () => {
  const store = memoryStore();
  let n = 0;
  const stripeClient = fakeStripe(() => ({ id: `pi_${++n}` }));
  const events: string[] = [];
  const mp = createMachinePayments({
    config: resolveMppConfig(LIVE_ENV),
    realm: "test.local",
    store,
    stripeClient,
    onEvent: (e) => events.push(e.kind),
  });
  assert.equal(mp.health().state, "ready");
  assert.equal(mp.health().key, "rk_live_…0000");

  const serve = async (request: Request) => {
    const out = await mp.charge(
      { product: IMAGE, scope: "/api/mpp/generate", meta: { v: "1" } },
      request,
    );
    if (out.kind !== "paid") return out.response;
    return out.respond(Response.json({ jobId: "job_1", paid: out.reference }));
  };

  // Unpaid probe.
  const first = await serve(
    new Request("http://t/api/mpp/generate", { method: "POST", body: "{}" }),
  );
  assert.equal(first.status, 402);
  const www = first.headers.get("www-authenticate") ?? "";
  assert.match(www, /^Payment /);
  assert.match(www, /method="stripe"/);
  assert.match(www, /realm="test.local"/);
  // amount is in the base64url `request` param — decode and check 50 cents EUR
  const reqParam = /request="([^"]+)"/.exec(www)?.[1] ?? "";
  const decoded = JSON.parse(Buffer.from(reqParam, "base64url").toString());
  assert.equal(decoded.amount, "50");
  assert.equal(decoded.currency, "eur");
  assert.equal(decoded.methodDetails.networkId, "profile_unit_test");
  assert.equal(stripeClient.calls.length, 0);
  assert.equal(store.rows.length, 0);

  // The agent pays and retries.
  const paid = await agent(serve).fetch("http://t/api/mpp/generate", {
    method: "POST",
    body: JSON.stringify({ prompt: "a chair" }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(paid.status, 200);
  const body = await paid.json();
  assert.equal(body.jobId, "job_1");
  assert.equal(body.paid, "pi_1");
  assert.ok(paid.headers.get("payment-receipt"));
  assert.equal(stripeClient.calls.length, 1);
  const call = stripeClient.calls[0] as {
    params: Record<string, unknown>;
    options: Record<string, unknown>;
  };
  assert.equal(call.params.amount, 50);
  assert.equal(call.params.currency, "eur");
  assert.equal(call.params.confirm, true);
  assert.equal(call.params.shared_payment_granted_token, "spt_test_1");
  assert.match(String(call.options.idempotencyKey), /^mpp_.*_spt_test_1$/);

  assert.equal(store.rows.length, 1);
  assert.deepEqual(
    { ...store.rows[0], meta: store.rows[0]?.meta },
    {
      reference: "pi_1",
      product: "image_1",
      amountCents: 50,
      currency: "eur",
      scope: "/api/mpp/generate",
      livemode: true,
      meta: { v: "1" },
    },
  );
  // One probe + the agent's own unpaid first request → two challenges, then one payment.
  assert.deepEqual(events, ["challenge", "challenge", "paid"]);
});

test("idempotency: a replayed credential is a 402 (Stripe replay) and a re-seen reference is a 409 (our store)", async () => {
  const store = memoryStore();
  let replay = false;
  const stripeClient = fakeStripe(() => ({ id: "pi_same", replayed: replay }));
  const mp = createMachinePayments({
    config: resolveMppConfig(LIVE_ENV),
    realm: "test.local",
    store,
    stripeClient,
  });

  let credential: string | null = null;
  const serve = async (request: Request) => {
    if (request.headers.get("authorization")) {
      credential = request.headers.get("authorization");
    }
    const out = await mp.charge({ product: IMAGE, scope: "/s" }, request);
    if (out.kind !== "paid") return out.response;
    return out.respond(Response.json({ ok: true }));
  };

  const ok = await agent(serve).fetch("http://t/s", { method: "POST", body: "{}" });
  assert.equal(ok.status, 200);
  assert.ok(credential);

  // 1) Stripe says this idempotency key was already used → mppx refuses → 402.
  replay = true;
  const replayed = await serve(
    new Request("http://t/s", {
      method: "POST",
      body: "{}",
      headers: { authorization: credential! },
    }),
  );
  assert.equal(replayed.status, 402);
  assert.match(await replayed.text(), /already been processed/);
  assert.equal(store.rows.length, 1);

  // 2) Even if Stripe did NOT flag the replay, the same reference cannot be
  //    redeemed twice on our side.
  replay = false;
  const dup = await serve(
    new Request("http://t/s", {
      method: "POST",
      body: "{}",
      headers: { authorization: credential! },
    }),
  );
  assert.equal(dup.status, 409);
  const problem = await dup.json();
  assert.equal(problem.reference, "pi_same");
  assert.equal(store.rows.length, 1);
});

test("binding: a credential paid for one route/amount is refused on another", async () => {
  const store = memoryStore();
  let n = 0;
  const stripeClient = fakeStripe(() => ({ id: `pi_${++n}` }));
  const mp = createMachinePayments({
    config: resolveMppConfig(LIVE_ENV),
    realm: "test.local",
    store,
    stripeClient,
  });
  let credential: string | null = null;
  const cheap = async (request: Request) => {
    if (request.headers.get("authorization")) {
      credential = request.headers.get("authorization");
    }
    const out = await mp.charge({ product: IMAGE, scope: "/cheap" }, request);
    return out.kind === "paid" ? out.respond(Response.json({})) : out.response;
  };
  assert.equal((await agent(cheap).fetch("http://t/cheap", { method: "POST", body: "{}" })).status, 200);

  const four: MachineProduct = { id: "image_4", amountCents: 150, description: "Four" };
  const dear = await mp.charge(
    { product: four, scope: "/cheap" },
    new Request("http://t/cheap", { method: "POST", body: "{}", headers: { authorization: credential! } }),
  );
  assert.equal(dear.kind, "challenge");
  if (dear.kind === "challenge") assert.equal(dear.response.status, 402);

  const elsewhere = await mp.charge(
    { product: IMAGE, scope: "/other" },
    new Request("http://t/other", { method: "POST", body: "{}", headers: { authorization: credential! } }),
  );
  assert.equal(elsewhere.kind, "challenge");
  // Only the legitimate payment ever reached the store.
  assert.equal(store.rows.length, 1);
  assert.equal(stripeClient.calls.length, 1);
});

test("request body survives the 402 lifecycle (the app validates the SAME body it later delivers against)", async () => {
  const mp = createMachinePayments({
    config: resolveMppConfig(LIVE_ENV),
    realm: "t",
    store: memoryStore(),
    stripeClient: fakeStripe(() => ({ id: "pi_b" })),
  });
  const req = new Request("http://t/s", { method: "POST", body: '{"prompt":"x"}' });
  const out = await mp.charge({ product: IMAGE, scope: "/s" }, req);
  assert.equal(out.kind, "challenge");
  assert.deepEqual(await req.json(), { prompt: "x" });
});

// ─── limiter + tokens ─────────────────────────────────────────────────────────

test("challenge limiter: allows `max` hits per window, then reports seconds to wait", () => {
  const limiter = createChallengeLimiter({ max: 3, windowMs: 60_000 });
  const t0 = 1_000_000;
  assert.equal(limiter.hit("a", t0), null);
  assert.equal(limiter.hit("a", t0 + 1), null);
  assert.equal(limiter.hit("a", t0 + 2), null);
  const wait = limiter.hit("a", t0 + 3);
  assert.ok(wait !== null && wait >= 59 && wait <= 60);
  assert.equal(limiter.hit("b", t0 + 3), null, "other keys unaffected");
  assert.equal(limiter.hit("a", t0 + 60_001), null, "window slid");
});

test("tokens: plaintext once, hash stored, prefix visible", () => {
  const { token, hash } = mintToken("smj");
  assert.match(token, /^smj_[A-Za-z0-9_-]{43}$/);
  assert.equal(hash, hashToken(token));
  assert.notEqual(mintToken("smj").token, token);
});

// ─── stablecoin rail (USDC on Base Sepolia / Base, test mode) ─────────────────

const SANDBOX_ENV = {
  STRIPE_SANDBOX_KEY: "rk_test_unitkey_000000000000000000000",
  STRIPE_SANDBOX_PROFILE_ID: "profile_test_unit",
};

const TODAY = new Date();
const TODAY_ISO_DATE = TODAY.toISOString().slice(0, 10);
const STALE_ISO_DATE = new Date(TODAY.getTime() - 10 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);

const FRESH_RATE: EurUsdRate = {
  rate: "1.0704",
  asOf: TODAY_ISO_DATE,
  source: "ECB euro reference rate",
};

const NOW = () => new Date();
const STRIPE_DEPOSIT_ADDR =
  "0x1111111111111111111111111111111111111111" as const;
const WALLET_ADDR =
  "0x2222222222222222222222222222222222222222" as const;
// Deterministic Foundry/Anvil test key #0 — never holds real funds.
const TEST_BUYER_ACCOUNT = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);

function parsePaymentChallenges(wwwAuthenticate: string): Array<{
  method: string;
  intent: string;
  realm: string;
  request: Record<string, unknown>;
  opaque: Record<string, string> | null;
}> {
  const matches = [...wwwAuthenticate.matchAll(/Payment\s+([^,]+(?:,(?!\s*Payment\s+)[^,]+)*)/g)];
  return matches.map((m) => {
    const chunk = m[1] ?? "";
    const get = (name: string) =>
      new RegExp(`${name}="([^"]+)"`).exec(chunk)?.[1] ?? "";
    const reqB64 = get("request");
    const opaqueB64 = get("opaque");
    return {
      method: get("method"),
      intent: get("intent"),
      realm: get("realm"),
      request: reqB64
        ? (JSON.parse(Buffer.from(reqB64, "base64url").toString()) as Record<
            string,
            unknown
          >)
        : {},
      opaque: opaqueB64
        ? (JSON.parse(
            Buffer.from(opaqueB64, "base64url").toString(),
          ) as Record<string, string>)
        : null,
    };
  });
}

function fakeStripeWithCrypto(options: {
  depositAddress?: `0x${string}` | null;
  listReturnsExisting?: boolean;
  failDeposit?: boolean;
} = {}): StripeLikeClient & {
  piCalls: Array<{ params: Record<string, unknown>; options?: Record<string, unknown> }>;
  rawCalls: Array<{
    method: "GET" | "POST";
    path: string;
    params?: Record<string, unknown>;
    options?: Record<string, unknown>;
  }>;
} {
  let n = 0;
  const piCalls: Array<{
    params: Record<string, unknown>;
    options?: Record<string, unknown>;
  }> = [];
  const rawCalls: Array<{
    method: "GET" | "POST";
    path: string;
    params?: Record<string, unknown>;
    options?: Record<string, unknown>;
  }> = [];
  const address =
    options.depositAddress === undefined
      ? STRIPE_DEPOSIT_ADDR
      : options.depositAddress;

  return {
    piCalls,
    rawCalls,
    paymentIntents: {
      create: async (params, reqOptions) => {
        piCalls.push({ params, options: reqOptions });
        return { id: `pi_crypto_${++n}`, status: "succeeded" };
      },
    },
    rawRequest: async (method, path, params, reqOptions) => {
      rawCalls.push({ method, path, params, options: reqOptions });
      if (options.failDeposit) {
        throw new Error("Crypto deposit addresses not enabled on this Stripe account");
      }
      if (method === "GET" && path.startsWith("/v1/crypto/deposit_addresses")) {
        return {
          data: options.listReturnsExisting && address ? [{ address }] : [],
        };
      }
      if (method === "POST" && path === "/v1/crypto/deposit_addresses") {
        return address ? { address } : {};
      }
      throw new Error(`Unexpected Stripe rawRequest: ${method} ${path}`);
    },
  };
}

function fakeFacilitator(txHash = "0x" + "ab".repeat(32)): StablecoinFacilitator & {
  verifyCalls: Array<{ payload: unknown; requirements: unknown }>;
  settleCalls: Array<{ payload: unknown; requirements: unknown }>;
} {
  const verifyCalls: Array<{ payload: unknown; requirements: unknown }> = [];
  const settleCalls: Array<{ payload: unknown; requirements: unknown }> = [];
  return {
    verifyCalls,
    settleCalls,
    verify: async (payload, requirements) => {
      verifyCalls.push({ payload, requirements });
      return { isValid: true, payer: TEST_BUYER_ACCOUNT.address };
    },
    settle: async (payload, requirements) => {
      settleCalls.push({ payload, requirements });
      return {
        success: true,
        transaction: txHash,
        network: "eip155:84532",
        payer: TEST_BUYER_ACCOUNT.address,
      };
    },
  };
}

function evmAgent(
  serve: (req: Request) => Promise<Response>,
  currency: typeof evmAssets.baseSepolia.USDC | typeof evmAssets.base.USDC = evmAssets.baseSepolia.USDC,
) {
  return ClientMppx.create({
    methods: [
      clientEvm.charge({
        account: TEST_BUYER_ACCOUNT,
        currencies: [currency],
      }),
    ],
    fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
      serve(input instanceof Request ? input : new Request(input, init)),
  });
}

test("stablecoin (a): switch off gives the exact current card-only 402 and never calls FX or crypto Stripe", async () => {
  const store = memoryStore();
  const stripeClient = fakeStripeWithCrypto();
  let fxCalls = 0;

  const mp = createMachinePayments({
    config: resolveMppConfig(SANDBOX_ENV),
    realm: "test.local",
    store,
    stripeClient,
    stablecoin: {
      env: {}, // STABLECOIN_RAIL unset → off
      getEurUsdRate: async () => {
        fxCalls += 1;
        return FRESH_RATE;
      },
      now: NOW,
      facilitator: fakeFacilitator(),
    },
  });

  assert.equal(mp.health().stablecoin?.state, "off");

  const out = await mp.charge(
    { product: IMAGE, scope: "/api/mpp/hire", meta: { residentId: "r_1" } },
    new Request("http://t/api/mpp/hire", { method: "POST", body: "{}" }),
  );
  assert.equal(out.kind, "challenge");
  if (out.kind !== "challenge") return;
  assert.equal(out.response.status, 402);

  const www = out.response.headers.get("www-authenticate") ?? "";
  const challenges = parsePaymentChallenges(www);
  assert.equal(challenges.length, 1);
  assert.equal(challenges[0]?.method, "stripe");
  assert.equal(challenges[0]?.request.amount, "50");
  assert.equal(challenges[0]?.request.currency, "eur");
  assert.equal(out.response.headers.get("payment-required"), null);
  assert.equal(fxCalls, 0);
  assert.equal(stripeClient.rawCalls.length, 0);
  assert.equal(stripeClient.piCalls.length, 0);
});

test("stablecoin (b): switch on with a fresh rate offers card + Base Sepolia USDC (0.55 for €0.50 at 1.0704) and settles via Stripe", async () => {
  const store = memoryStore();
  const stripeClient = fakeStripeWithCrypto();
  const facilitator = fakeFacilitator();

  const mp = createMachinePayments({
    config: resolveMppConfig(SANDBOX_ENV),
    realm: "test.local",
    store,
    stripeClient,
    stablecoin: {
      env: { STABLECOIN_RAIL: "on" }, // defaults: settlement=stripe, network=base-sepolia, spread=100bps
      getEurUsdRate: async () => FRESH_RATE,
      now: NOW,
      facilitator,
    },
  });

  assert.equal(mp.health().stablecoin?.state, "on");
  assert.equal(mp.health().stablecoin?.settlement, "stripe");
  assert.equal(mp.health().stablecoin?.network, "base-sepolia");
  assert.equal(mp.health().stablecoin?.livemode, false);

  const serve = async (request: Request) => {
    const out = await mp.charge(
      { product: IMAGE, scope: "/api/mpp/hire", meta: { residentId: "r_1" } },
      request,
    );
    if (out.kind !== "paid") return out.response;
    return out.respond(Response.json({ ok: true, ref: out.reference }));
  };

  // 1) Unpaid probe returns a 402 with BOTH stripe (EUR) and evm (Base Sepolia USDC 0.55).
  const probe = await serve(
    new Request("http://t/api/mpp/hire", { method: "POST", body: "{}" }),
  );
  assert.equal(probe.status, 402);

  const challenges = parsePaymentChallenges(
    probe.headers.get("www-authenticate") ?? "",
  );
  assert.equal(challenges.length, 2);
  const stripeChallenge = challenges.find((c) => c.method === "stripe");
  const evmChallenge = challenges.find((c) => c.method === "evm");
  assert.ok(stripeChallenge, "stripe card offer present");
  assert.ok(evmChallenge, "evm USDC offer present");

  assert.equal(stripeChallenge.request.amount, "50");
  assert.equal(stripeChallenge.request.currency, "eur");

  // €0.50 at 1.0704 with 1% spread → 0.55 USDC = 550000 atomic units (6 decimals).
  assert.equal(evmChallenge.request.amount, "550000");
  assert.equal(
    evmChallenge.request.currency,
    "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  );
  assert.equal(evmChallenge.request.recipient, STRIPE_DEPOSIT_ADDR);
  assert.equal(
    (evmChallenge.request.methodDetails as Record<string, unknown>)?.chainId,
    84532,
  );

  // Quote provenance is embedded in the challenge opaque/meta.
  assert.equal(evmChallenge.opaque?.fxRate, "1.0704");
  assert.equal(evmChallenge.opaque?.fxRateAsOf, TODAY_ISO_DATE);
  assert.equal(evmChallenge.opaque?.spreadBps, "100");
  assert.equal(evmChallenge.opaque?.payAmount, "0.55");
  assert.equal(evmChallenge.opaque?.payCurrency, "usdc");
  assert.equal(evmChallenge.opaque?.network, "base-sepolia");
  assert.equal(evmChallenge.opaque?.residentId, "r_1");

  // x402 PAYMENT-REQUIRED header is also emitted for x402 v2 clients.
  const paymentRequiredHeader = probe.headers.get("payment-required");
  assert.ok(paymentRequiredHeader, "PAYMENT-REQUIRED x402 header present");
  const x402Req = JSON.parse(
    Buffer.from(paymentRequiredHeader, "base64").toString("utf8"),
  ) as {
    x402Version: number;
    accepts: Array<Record<string, unknown>>;
  };
  assert.equal(x402Req.x402Version, 2);
  assert.equal(x402Req.accepts[0]?.amount, "550000");
  assert.equal(x402Req.accepts[0]?.network, "eip155:84532");
  assert.equal(x402Req.accepts[0]?.payTo, STRIPE_DEPOSIT_ADDR);

  // Stripe deposit address was fetched via the preview API (GET then POST when empty).
  assert.equal(stripeClient.rawCalls.length, 2);
  assert.equal(stripeClient.rawCalls[0]?.method, "GET");
  assert.equal(
    stripeClient.rawCalls[0]?.path,
    "/v1/crypto/deposit_addresses?network=base&limit=1",
  );
  assert.equal(
    stripeClient.rawCalls[0]?.options?.apiVersion,
    STRIPE_CRYPTO_PREVIEW_VERSION,
  );
  assert.equal(stripeClient.rawCalls[1]?.method, "POST");
  assert.equal(stripeClient.rawCalls[1]?.path, "/v1/crypto/deposit_addresses");
  assert.deepEqual(stripeClient.rawCalls[1]?.params, { network: "base" });

  // 2) An EVM agent signs an EIP-3009 authorization and settles through the mocked facilitator.
  const paid = await evmAgent(serve).fetch("http://t/api/mpp/hire", {
    method: "POST",
    body: JSON.stringify({ question: "hello" }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(paid.status, 200);
  const body = (await paid.json()) as { ok: boolean; ref: string };
  assert.equal(body.ok, true);
  assert.equal(body.ref, "0x" + "ab".repeat(32));
  assert.ok(paid.headers.get("payment-receipt"));

  // Deposit address was cached — no extra /v1/crypto/deposit_addresses calls on retry.
  assert.equal(stripeClient.rawCalls.length, 2);
  assert.equal(facilitator.verifyCalls.length, 1);
  assert.equal(facilitator.settleCalls.length, 1);

  // Settled on-chain transfer was recorded on Stripe via crypto PaymentIntent.
  assert.equal(stripeClient.piCalls.length, 1);
  const cryptoPi = stripeClient.piCalls[0];
  assert.equal(cryptoPi?.params.amount, 55);
  assert.equal(cryptoPi?.params.currency, "usd");
  assert.equal(cryptoPi?.params.confirm, true);
  assert.deepEqual(cryptoPi?.params.payment_method_types, ["crypto"]);
  assert.deepEqual(cryptoPi?.params.payment_method_data, { type: "crypto" });
  assert.deepEqual(cryptoPi?.params.payment_method_options, {
    crypto: {
      mode: "transaction_verification",
      transaction_verification_options: {
        network: "base",
        transaction_hash: "0x" + "ab".repeat(32),
      },
    },
  });
  assert.equal(cryptoPi?.options?.apiVersion, STRIPE_CRYPTO_PREVIEW_VERSION);
  assert.equal(cryptoPi?.options?.idempotencyKey, "0x" + "ab".repeat(32));

  // Ledger records EUR cents as today, with the quote in PaymentRecord.meta and livemode=false.
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0]?.reference, "0x" + "ab".repeat(32));
  assert.equal(store.rows[0]?.amountCents, 50);
  assert.equal(store.rows[0]?.currency, "eur");
  assert.equal(store.rows[0]?.livemode, false);
  assert.equal(store.rows[0]?.meta.fxRate, "1.0704");
  assert.equal(store.rows[0]?.meta.fxRateAsOf, TODAY_ISO_DATE);
  assert.equal(store.rows[0]?.meta.spreadBps, "100");
  assert.equal(store.rows[0]?.meta.payAmount, "0.55");
  assert.equal(store.rows[0]?.meta.payCurrency, "usdc");
  assert.equal(store.rows[0]?.meta.network, "base-sepolia");
  assert.equal(store.rows[0]?.meta.residentId, "r_1");
  assert.equal(store.rows[0]?.meta.stripePaymentIntentId, "pi_crypto_1");

  // 3) Card agents still work on the exact same dual-method endpoint with no USDC quote in card meta.
  const cardPaid = await agent(serve, "spt_dual_card_1").fetch(
    "http://t/api/mpp/hire",
    { method: "POST", body: "{}" },
  );
  assert.equal(cardPaid.status, 200);
  assert.equal(store.rows.length, 2);
  assert.equal(store.rows[1]?.currency, "eur");
  assert.equal(store.rows[1]?.amountCents, 50);
  assert.equal(store.rows[1]?.meta.fxRate, undefined);
  assert.equal(store.rows[1]?.meta.residentId, "r_1");
});

test("stablecoin (c): stale rate or missing rate falls back to card-only 402", async () => {
  const staleRate: EurUsdRate = {
    rate: "1.0704",
    asOf: STALE_ISO_DATE, // 10 days old > 5 day limit
    source: "ECB euro reference rate",
  };

  for (const [label, supplier] of [
    ["stale rate", async () => staleRate],
    ["missing rate", async () => null],
  ] as const) {
    const store = memoryStore();
    const stripeClient = fakeStripeWithCrypto();
    const mp = createMachinePayments({
      config: resolveMppConfig(SANDBOX_ENV),
      realm: "test.local",
      store,
      stripeClient,
      stablecoin: {
        env: { STABLECOIN_RAIL: "on" },
        getEurUsdRate: supplier,
        now: NOW,
        facilitator: fakeFacilitator(),
      },
    });

    const serve = async (request: Request) => {
      const out = await mp.charge(
        { product: IMAGE, scope: "/api/mpp/hire" },
        request,
      );
      return out.kind === "paid" ? out.respond(Response.json({ ok: true })) : out.response;
    };

    const probe = await serve(
      new Request("http://t/api/mpp/hire", { method: "POST", body: "{}" }),
    );
    assert.equal(probe.status, 402, label);
    const challenges = parsePaymentChallenges(
      probe.headers.get("www-authenticate") ?? "",
    );
    assert.equal(challenges.length, 1, `${label}: only one method`);
    assert.equal(challenges[0]?.method, "stripe", `${label}: card only`);
    assert.equal(probe.headers.get("payment-required"), null, `${label}: no x402 header`);
    assert.equal(stripeClient.rawCalls.length, 0, `${label}: never touches crypto deposit API`);

    // Card payment still succeeds even when FX rate is stale/missing.
    const paid = await agent(serve, `spt_${label.replace(/\s+/g, "_")}`).fetch(
      "http://t/api/mpp/hire",
      { method: "POST", body: "{}" },
    );
    assert.equal(paid.status, 200, `${label}: card still works`);
  }
});

test("stablecoin: wallet settlement uses config.recipient directly; Base mainnet selects Base USDC; Stripe deposit errors degrade to card-only", async () => {
  // 1) Wallet settlement on Base Sepolia never calls Stripe crypto endpoints.
  {
    const store = memoryStore();
    const stripeClient = fakeStripeWithCrypto();
    const facilitator = fakeFacilitator("0x" + "cd".repeat(32));
    const mp = createMachinePayments({
      config: resolveMppConfig(SANDBOX_ENV),
      realm: "test.local",
      store,
      stripeClient,
      stablecoin: {
        env: {
          STABLECOIN_RAIL: "on",
          STABLECOIN_SETTLEMENT: "wallet",
          STABLECOIN_RECIPIENT: WALLET_ADDR,
        },
        getEurUsdRate: async () => FRESH_RATE,
        now: NOW,
        facilitator,
      },
    });

    const serve = async (request: Request) => {
      const out = await mp.charge({ product: IMAGE, scope: "/w" }, request);
      return out.kind === "paid" ? out.respond(Response.json({ ok: true })) : out.response;
    };

    const probe = await serve(new Request("http://t/w", { method: "POST", body: "{}" }));
    const evmChallenge = parsePaymentChallenges(
      probe.headers.get("www-authenticate") ?? "",
    ).find((c) => c.method === "evm");
    assert.equal(evmChallenge?.request.recipient, WALLET_ADDR);

    const paid = await evmAgent(serve).fetch("http://t/w", { method: "POST", body: "{}" });
    assert.equal(paid.status, 200);
    assert.equal(stripeClient.rawCalls.length, 0);
    assert.equal(stripeClient.piCalls.length, 0);
    assert.equal(store.rows[0]?.amountCents, 50);
    assert.equal(store.rows[0]?.meta.stripePaymentIntentId, undefined);
  }

  // 2) Mainnet network="base" selects assets.base.USDC (chainId 8453) when a facilitator is supplied,
  //    and falls back to card-only if no facilitator is configured on mainnet.
  {
    const mpMainnet = createMachinePayments({
      config: resolveMppConfig(SANDBOX_ENV),
      realm: "test.local",
      store: memoryStore(),
      stripeClient: fakeStripeWithCrypto({ listReturnsExisting: true }),
      stablecoin: {
        env: { STABLECOIN_RAIL: "on", STABLECOIN_NETWORK: "base" },
        getEurUsdRate: async () => FRESH_RATE,
        now: NOW,
        facilitator: fakeFacilitator(),
      },
    });
    const out = await mpMainnet.charge(
      { product: IMAGE, scope: "/m" },
      new Request("http://t/m", { method: "POST", body: "{}" }),
    );
    assert.equal(out.kind, "challenge");
    if (out.kind === "challenge") {
      const evmChallenge = parsePaymentChallenges(
        out.response.headers.get("www-authenticate") ?? "",
      ).find((c) => c.method === "evm");
      assert.equal(
        evmChallenge?.request.currency,
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      );
      assert.equal(
        (evmChallenge?.request.methodDetails as Record<string, unknown>)?.chainId,
        8453,
      );
      assert.equal(evmChallenge?.opaque?.network, "base");
    }

    const mpMainnetNoFac = createMachinePayments({
      config: resolveMppConfig(SANDBOX_ENV),
      realm: "test.local",
      store: memoryStore(),
      stripeClient: fakeStripeWithCrypto({ listReturnsExisting: true }),
      stablecoin: {
        env: { STABLECOIN_RAIL: "on", STABLECOIN_NETWORK: "base" },
        getEurUsdRate: async () => FRESH_RATE,
        now: NOW,
      },
    });
    assert.equal(mpMainnetNoFac.health().stablecoin?.state, "off");
    const noFacOut = await mpMainnetNoFac.charge(
      { product: IMAGE, scope: "/m" },
      new Request("http://t/m", { method: "POST", body: "{}" }),
    );
    assert.equal(noFacOut.kind, "challenge");
    if (noFacOut.kind === "challenge") {
      const methods = parsePaymentChallenges(
        noFacOut.response.headers.get("www-authenticate") ?? "",
      ).map((c) => c.method);
      assert.deepEqual(methods, ["stripe"]);
    }
  }

  // 3) If Stripe rejects /v1/crypto/deposit_addresses, fail closed to card-only instead of throwing.
  {
    const mpUnavailable = createMachinePayments({
      config: resolveMppConfig(SANDBOX_ENV),
      realm: "test.local",
      store: memoryStore(),
      stripeClient: fakeStripeWithCrypto({ failDeposit: true }),
      stablecoin: {
        env: { STABLECOIN_RAIL: "on" },
        getEurUsdRate: async () => FRESH_RATE,
        now: NOW,
        facilitator: fakeFacilitator(),
      },
    });
    const out = await mpUnavailable.charge(
      { product: IMAGE, scope: "/f" },
      new Request("http://t/f", { method: "POST", body: "{}" }),
    );
    assert.equal(out.kind, "challenge");
    if (out.kind === "challenge") {
      assert.equal(out.response.status, 402);
      const methods = parsePaymentChallenges(
        out.response.headers.get("www-authenticate") ?? "",
      ).map((c) => c.method);
      assert.deepEqual(methods, ["stripe"]);
    }
  }
});
