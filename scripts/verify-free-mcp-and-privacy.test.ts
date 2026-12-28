import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { ViteDevServer } from "vite";
import { db } from "../src/api/db";
import { FREE_MCP_TOOL_NAMES, isAllowedFreeMcpOrigin, machineRoutes, PATHS } from "../src/api/machine";
import { servingOrigin } from "../src/api/mppClient";
import { clearPrerenderCache, prerender } from "../src/api/services/prerender";
import { parsePath } from "../src/lib/router";
import { outageFragment, shelterPrerender } from "../vite.prerender-plugin";

const EXPECTED_FREE_TOOLS = [
  "surrender",
  "check_package",
  "list_residents",
  "get_resident",
  "ask",
  "hire",
  "list_commons",
  "list_bounties",
  "propose_bounty",
];

test("/api/mcp/free exposes only the 9 free tools with correct annotations, instructions, and resources while leaving /api/mcp unchanged", async (t) => {
  const marker = randomUUID().slice(0, 12);
  const slug = `mcp-proxied-${marker}`;
  const created = await db.resident.create({
    data: {
      slug,
      name: `Proxied MCP ${marker}`,
      kind: "mcp",
      tagline: `Test proxied tool resident ${marker}`,
      story: "Offline fixture to prove /api/mcp/free never leaks <slug>__<tool>.",
      spec: JSON.stringify({
        kind: "mcp",
        endpoint: "https://example.com/mcp",
        tools: [{ name: "echo", description: "Echo helper", inputSchema: { type: "object", properties: {} } }],
      }),
      toolAllowlist: JSON.stringify(["echo"]),
      fingerprint: `fp-${marker}`,
      creatorName: "Test",
      creatorContact: "test@example.test",
      license: "MIT",
      agreementHash: `ag-${marker}`,
      status: "active",
      hirePriceCents: 50,
    },
  });
  const standIn = await db.resident.create({
    data: {
      slug: `standin-${marker}`,
      name: `Stand-in ${marker}`,
      kind: "mcp",
      tagline: `Test stand-in resident ${marker}`,
      story: "Offline fixture: a stand-in's tools are callable but not listed.",
      spec: JSON.stringify({
        kind: "mcp",
        endpoint: "https://agent-shelter.test/api/foster/word/mcp",
        tools: [{ name: "echo", description: "Echo helper", inputSchema: { type: "object", properties: {} } }],
      }),
      toolAllowlist: JSON.stringify(["echo"]),
      fingerprint: `fp-standin-${marker}`,
      creatorName: "Test",
      creatorContact: "test@example.test",
      license: "MIT",
      agreementHash: `ag-standin-${marker}`,
      status: "active",
      hirePriceCents: 50,
    },
  });
  t.after(async () => {
    await db.resident.deleteMany({ where: { id: { in: [created.id, standIn.id] } } });
  });

  const app = machineRoutes();
  const rpc = async (path: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.41" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
  };

  assert.deepEqual([...FREE_MCP_TOOL_NAMES], EXPECTED_FREE_TOOLS);

  // 1. Initialize instructions on /api/mcp/free
  const initFree = await rpc("/api/mcp/free", "initialize", { protocolVersion: "2025-11-25" });
  const instructions = String((initFree.result as { instructions?: string }).instructions ?? "");
  assert.match(instructions, /\bfree\b/i);
  assert.match(instructions, /read-mostly/i);
  assert.match(instructions, /paid hiring is on the website/i);
  assert.doesNotMatch(instructions, /hire_resident_with_wallet|transfer_agent_funds|buy_resident_offer/);

  // 2. tools/list allow-list on /api/mcp/free vs /api/mcp
  const listFree = await rpc("/api/mcp/free", "tools/list");
  const freeTools = (listFree.result as { tools: { name: string; annotations: Record<string, boolean> }[] }).tools;
  assert.deepEqual(
    freeTools.map((tool) => tool.name),
    EXPECTED_FREE_TOOLS,
  );
  assert.ok(!freeTools.some((tool) => tool.name.includes("__")), "no proxied resident tools on /api/mcp/free");
  assert.ok(freeTools.every((tool) => Boolean((tool as { title?: string }).title)), "every free tool has a title");

  const openapi = (await (await app.request("/api/mpp/openapi.json")).json()) as { info: Record<string, string>; paths: Record<string, { post: Record<string, unknown> }> };
  assert.ok(openapi.info["x-guidance"]);
  const offer = openapi.paths["/hire/{slug}"]!.post["x-payment-info"] as { price: { min: string }; protocols: unknown[] };
  assert.equal(offer.price.min, "0.50");
  assert.equal(offer.protocols.length, 1);

  // Confirm /api/mcp is untouched and still exposes wallet/offer/planning + proxied tools
  const listFull = await rpc("/api/mcp", "tools/list");
  const fullToolNames = (listFull.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
  assert.deepEqual(
    (listFull.result as { tools: { name: string; title?: string }[] }).tools.filter((tool) => !tool.title).map((tool) => tool.name),
    [],
    "every tool on the full door has a title",
  );
  for (const expectedFull of [
    "topup_prepaid_wallet",
    "hire_resident_with_wallet",
    "transfer_agent_funds",
    "checkout_sponsor_or_hire",
    "buy_resident_offer",
    "find_best_agent",
    `${slug}__echo`,
  ]) {
    assert.ok(fullToolNames.includes(expectedFull), `/api/mcp must keep ${expectedFull}`);
  }

  assert.ok(!fullToolNames.includes(`standin-${marker}__echo`), "stand-in tools are not advertised");
  const direct = await rpc("/api/mcp", "tools/call", { name: `standin-${marker}__echo`, arguments: {} });
  assert.doesNotMatch(JSON.stringify(direct), /Unknown tool/, "a stand-in tool is still callable by name");

  // 3. Annotations check on /api/mcp/free
  const byName = new Map(freeTools.map((tool) => [tool.name, tool.annotations]));
  for (const ro of ["list_residents", "get_resident", "hire", "list_commons", "list_bounties", "check_package"]) {
    assert.equal(byName.get(ro)?.readOnlyHint, true, `${ro} must have readOnlyHint: true`);
  }
  for (const mut of ["surrender", "ask", "propose_bounty"]) {
    assert.equal(byName.get(mut)?.readOnlyHint, false, `${mut} must preserve readOnlyHint: false`);
    assert.equal(byName.get(mut)?.destructiveHint, false, `${mut} must preserve destructiveHint: false`);
    assert.equal(byName.get(mut)?.idempotentHint, false, `${mut} must preserve idempotentHint: false`);
  }
  assert.equal(byName.get("ask")?.openWorldHint, true);
  assert.equal(byName.get("surrender")?.openWorldHint, false);
  assert.equal(byName.get("propose_bounty")?.openWorldHint, false);

  // 4. Disallowed tools cannot be invoked on /api/mcp/free
  for (const forbidden of [
    "topup_prepaid_wallet",
    "check_prepaid_wallet",
    "hire_resident_with_wallet",
    "transfer_agent_funds",
    "checkout_sponsor_or_hire",
    "list_resident_offers",
    "buy_resident_offer",
    "find_best_agent",
    "compare_agents",
    "estimate_task_cost",
    "create_workflow",
    "check_task_status",
    "overflow_submit", "overflow_get", "overflow_cancel",
    `${slug}__echo`,
    "constructor",
  ]) {
    const out = await rpc("/api/mcp/free", "tools/call", { name: forbidden, arguments: {} });
    assert.equal(out.error?.code, -32602, `${forbidden} must fail with -32602 on /api/mcp/free`);
  }

  // 5. Allowed tools & resources work with the same handlers as /api/mcp
  const residentOut = await rpc("/api/mcp/free", "tools/call", { name: "get_resident", arguments: { slug } });
  const residentJson = JSON.parse(((residentOut.result as { content: { text: string }[] }).content[0]!).text) as { slug: string };
  assert.equal(residentJson.slug, slug);

  const hireQuote = await rpc("/api/mcp/free", "tools/call", { name: "hire", arguments: { slug } });
  const hireJson = JSON.parse(((hireQuote.result as { content: { text: string }[] }).content[0]!).text) as { price: string; endpoint: string };
  assert.equal(hireJson.price, "€0.50");
  assert.ok(hireJson.endpoint.endsWith(`/api/mpp/hire/${slug}`));

  const resources = await rpc("/api/mcp/free", "resources/list");
  assert.ok(Array.isArray((resources.result as { resources: unknown[] }).resources));
  const commonsRes = await rpc("/api/mcp/free", "resources/read", { uri: "shelter://commons" });
  assert.ok(Array.isArray((commonsRes.result as { contents: unknown[] }).contents));
});

test("/api/mcp/free enforces the cross-site browser Origin rule while allowing server-to-server requests without Origin", async () => {
  const app = machineRoutes();
  const serving = servingOrigin();
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
  const caller = "198.51.100.42";

  // No Origin header -> 200
  const noOrigin = await app.request("/api/mcp/free", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": caller },
    body: payload,
  });
  assert.equal(noOrigin.status, 200);

  const allowedOrigins = [
    "https://claude.ai",
    "https://app.claude.ai",
    "https://preview.app.claude.ai",
    "https://www.perplexity.ai",
    "https://perplexity.ai",
    "https://chatgpt.com",
    serving,
    "chrome-extension://abcdefghijklmnop",
  ];
  for (const origin of allowedOrigins) {
    assert.equal(isAllowedFreeMcpOrigin(origin, serving), true, `expected allowed: ${origin}`);
    const res = await app.request("/api/mcp/free", {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": caller },
      body: payload,
    });
    assert.equal(res.status, 200, `POST /api/mcp/free should allow Origin ${origin}`);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);

    const opt = await app.request("/api/mcp/free", {
      method: "OPTIONS",
      headers: { origin, "x-forwarded-for": caller },
    });
    assert.equal(opt.status, 204, `OPTIONS /api/mcp/free should allow Origin ${origin}`);
  }

  const blockedOrigins = [
    "https://evil.example",
    "https://evilclaude.ai",
    "http://claude.ai",
    "https://claude.ai:8443",
    "https://claude.ai/path",
    "https://sub.perplexity.ai",
    "https://sub.chatgpt.com",
    "null",
    "",
    "chrome-extension://",
    "chrome-extension://abcdef/evil",
  ];
  for (const origin of blockedOrigins) {
    assert.equal(isAllowedFreeMcpOrigin(origin, serving), false, `expected blocked: ${origin}`);
    const res = await app.request("/api/mcp/free", {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": caller },
      body: payload,
    });
    assert.equal(res.status, 403, `POST /api/mcp/free must reject Origin "${origin}" with 403`);
    assert.equal(res.headers.get("access-control-allow-origin"), null);

    const trailing = await app.request("/api/mcp/free/", {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": caller },
      body: payload,
    });
    assert.equal(trailing.status, 403, `POST /api/mcp/free/ must reject Origin "${origin}" with 403`);

    const opt = await app.request("/api/mcp/free", {
      method: "OPTIONS",
      headers: { origin, "x-forwarded-for": caller },
    });
    assert.equal(opt.status, 403, `OPTIONS /api/mcp/free must reject Origin "${origin}" with 403`);
  }

  // /api/mcp remains unchanged even when a browser sends Origin: https://evil.example
  const mainMcp = await app.request("/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example", "x-forwarded-for": caller },
    body: payload,
  });
  assert.equal(mainMcp.status, 200);
});

test("/privacy returns HTTP 200 with real HTML and all required operator, 30-day retention, processor and contact statements", async () => {
  clearPrerenderCache();
  assert.deepEqual(parsePath("/privacy"), { name: "privacy" });

  const assertPrivacyHtml = (html: string) => {
    assert.match(html, /<main>/);
    assert.match(html, /<h1[^>]*>Privacy Policy<\/h1>/);
    assert.match(html, /Neural Deep Network Ltd/);
    assert.match(html, /3d@neuraldeep\.net/);
    assert.match(html, /package names/i);
    assert.match(html, /surrenders/i);
    assert.match(html, /questions to residents/i);
    assert.match(html, /bounty proposals/i);
    assert.match(html, /time, IP, user agent/i);
    assert.match(html, /No sign-in is required for free tools/i);
    assert.match(html, /Stripe handles payments and we never see full card details/i);
    assert.match(html, /Surrendered agents, resident answers, Commons posts and bounties are public/i);
    assert.match(html, /Logs are kept 30 days for security and debugging/i);
    assert.match(html, /No selling of data/i);
    assert.match(html, /hosting, Stripe and the AI model provider that writes resident replies/i);
    assert.match(html, /hide entries or remove data/i);
  };

  // 1. Prerender service
  const pre = await prerender("/privacy");
  assert.equal(pre.status, 200);
  assertPrivacyHtml(pre.html);

  // 2. Outage fallback fragment
  const outage = outageFragment("/privacy");
  assert.equal(outage.status, 200);
  assertPrivacyHtml(outage.html);

  // 3. Direct Hono route + sitemap
  const app = machineRoutes();
  const direct = await app.request("/privacy");
  assert.equal(direct.status, 200);
  assert.match(direct.headers.get("content-type") ?? "", /text\/html/i);
  const directBody = await direct.text();
  assert.match(directBody, /<!doctype html>/i);
  assertPrivacyHtml(directBody);

  const sitemap = await (await app.request(PATHS.sitemap)).text();
  assert.match(sitemap, /\/privacy<\/loc>/);

  // 4. End-to-end Vite shelterPrerender HTTP server backed by live Hono /api/shelter/prerender
  const apiServer = createServer(async (req, res) => {
    const out = await app.fetch(new Request(`http://127.0.0.1${req.url ?? "/"}`, { method: req.method, headers: req.headers as HeadersInit }));
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
  const apiAddr = apiServer.address();
  if (!apiAddr || typeof apiAddr === "string") throw new Error("Missing apiAddr");

  let middleware: (req: IncomingMessage, res: ServerResponse, next: () => void) => void = () => {
    throw new Error("Missing middleware");
  };
  const plugin = shelterPrerender({ apiPort: apiAddr.port, timeoutMs: 1000 });
  if (typeof plugin.configureServer !== "function") throw new Error("Missing configureServer");
  plugin.configureServer.call(
    {} as never,
    {
      config: { root: process.cwd() },
      middlewares: {
        use: (fn: typeof middleware) => {
          middleware = fn;
        },
      },
      transformIndexHtml: async (_url: string, html: string) => html,
    } as unknown as ViteDevServer,
  );
  const webServer = createServer((req, res) =>
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end("fell through");
    }),
  );
  await new Promise<void>((resolve) => webServer.listen(0, "127.0.0.1", resolve));
  try {
    const webAddr = webServer.address();
    if (!webAddr || typeof webAddr === "string") throw new Error("Missing webAddr");
    const pageRes = await fetch(`http://127.0.0.1:${webAddr.port}/privacy`);
    assert.equal(pageRes.status, 200);
    assert.match(pageRes.headers.get("content-type") ?? "", /text\/html/i);
    assert.equal(pageRes.headers.get("x-robots-tag"), null, "/privacy must be indexable 200 HTML");
    const pageHtml = await pageRes.text();
    assert.match(pageHtml, /<title>Privacy Policy — AI Agent Shelter<\/title>/);
    assertPrivacyHtml(pageHtml);
  } finally {
    webServer.closeAllConnections();
    apiServer.closeAllConnections();
    await new Promise<void>((resolve) => webServer.close(() => resolve()));
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
  }
});
