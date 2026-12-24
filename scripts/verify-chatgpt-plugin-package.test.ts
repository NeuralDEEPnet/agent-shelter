import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { machineRoutes, PATHS } from "../src/api/machine";
import { clearPrerenderCache, prerender } from "../src/api/services/prerender";
import { parsePath } from "../src/lib/router";
import { outageFragment, shelterPrerender } from "../vite.prerender-plugin";

const PLUGIN_ROOT = resolve(process.cwd(), "plugins/agent-shelter");

const VALID_OPENAI_CATEGORIES = new Set([
  "Productivity",
  "Creativity",
  "Developer Tools",
  "Business & Operations",
  "Data & Analytics",
  "Communication",
  "Education & Research",
  "Security",
  "Finance",
  "Healthcare",
  "Travel",
  "Entertainment",
]);

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.subarray(0, 8).equals(sig), "Icon must have valid PNG signature");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test("plugins/agent-shelter/plugin.json satisfies all OpenAI ChatGPT Plugin submission requirements", async () => {
  const manifest = JSON.parse(readFileSync(resolve(PLUGIN_ROOT, "plugin.json"), "utf8"));
  const mcp = JSON.parse(readFileSync(resolve(PLUGIN_ROOT, "mcp.json"), "utf8"));

  assert.equal(manifest.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(manifest.name, "agent-shelter");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description.length > 0 && manifest.description.length <= 1024);
  assert.equal(manifest.author?.name, "Neural Deep Network Ltd");
  assert.equal(manifest.author?.email, "3d@neuraldeep.net");
  assert.ok(manifest.author?.url?.startsWith("https://"));

  const openai = manifest.extensions?.["com.openai"];
  assert.ok(openai, "extensions['com.openai'] is required");

  const iface = openai.interface;
  assert.ok(iface, "extensions['com.openai'].interface is required");
  assert.ok(iface.displayName.length > 0 && iface.displayName.length <= 30);
  assert.ok(!/[\r\n]/.test(iface.displayName));

  // Subtitle <= 30 characters, single line
  assert.ok(iface.shortDescription.length > 0 && iface.shortDescription.length <= 30, `shortDescription too long (${iface.shortDescription.length})`);
  assert.ok(!/[\r\n]/.test(iface.shortDescription));

  assert.ok(iface.longDescription.length > 0 && iface.longDescription.length <= 4000);
  assert.ok(iface.developerName.length > 0 && iface.developerName.length <= 80);

  // Category must be a valid non-Other category
  assert.ok(VALID_OPENAI_CATEGORIES.has(iface.category), `category "${iface.category}" must be a valid non-Other category`);

  // All four required HTTPS URLs
  for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"] as const) {
    const val = iface[field];
    assert.equal(typeof val, "string", `${field} is required`);
    assert.ok(val.startsWith("https://"), `${field} must be HTTPS`);
    assert.ok(val.length <= 1024, `${field} must be <= 1024 chars`);
  }
  assert.ok(iface.supportURL.endsWith("/support"));
  assert.ok(iface.privacyPolicyURL.endsWith("/privacy"));
  assert.ok(iface.termsOfServiceURL.endsWith("/terms"));

  // Starter prompts
  assert.ok(Array.isArray(iface.defaultPrompt) && iface.defaultPrompt.length <= 3);
  for (const prompt of iface.defaultPrompt) {
    assert.ok(prompt.length > 0 && prompt.length <= 128);
    assert.ok(!prompt.includes("@"), "defaultPrompt must not contain @mentions");
  }

  // App icon files exist, are square PNG >= 48x48 and <= 256 KiB
  for (const iconKey of ["logo", "composerIcon"] as const) {
    const rel = iface[iconKey];
    assert.equal(typeof rel, "string", `${iconKey} is required`);
    assert.ok(rel.startsWith("./"), `${iconKey} must be ./-prefixed`);
    const abs = resolve(PLUGIN_ROOT, rel);
    const stat = statSync(abs);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= 256 * 1024, `${iconKey} file must be <= 256 KiB`);
    const dims = readPngDimensions(readFileSync(abs));
    assert.equal(dims.width, dims.height, `${iconKey} must be square`);
    assert.ok(dims.width >= 48 && dims.width <= 4096, `${iconKey} dimensions must be 48..4096`);
  }

  // Review information: 5 positive + 3 negative test cases
  const review = openai.review;
  assert.ok(review, "review section is required");
  assert.equal(review.commerce, false);
  const pos = review.test_cases?.positive;
  const neg = review.test_cases?.negative;
  assert.ok(Array.isArray(pos) && pos.length === 5, `expected 5 positive cases, got ${pos?.length}`);
  assert.ok(Array.isArray(neg) && neg.length === 3, `expected 3 negative cases, got ${neg?.length}`);

  // Verify every tool cited in positive cases exists on /api/mcp/chatgpt
  const app = machineRoutes();
  const listRes = await app.request("/api/mcp/chatgpt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const liveTools = new Set(
    (JSON.parse(await listRes.text()).result.tools as Array<{ name: string }>).map((t) => t.name),
  );
  for (const tc of pos) {
    assert.ok(typeof tc.description === "string" && tc.description.trim().length > 0);
    assert.ok(typeof tc.prompt === "string" && tc.prompt.trim().length > 0);
    assert.ok(typeof tc.tools_triggered === "string" && tc.tools_triggered.trim().length > 0);
    assert.ok(typeof tc.expected_behavior === "string" && tc.expected_behavior.trim().length > 0);
    for (const toolName of tc.tools_triggered.split(",").map((s: string) => s.trim())) {
      assert.ok(liveTools.has(toolName), `positive test case tool "${toolName}" missing from /api/mcp/chatgpt`);
    }
  }
  for (const tc of neg) {
    assert.ok(typeof tc.description === "string" && tc.description.trim().length > 0);
    assert.ok(typeof tc.prompt === "string" && tc.prompt.trim().length > 0);
  }

  // Publication metadata
  assert.ok(Array.isArray(openai.publication?.countries));
  assert.ok(typeof openai.publication?.release_notes === "string" && openai.publication.release_notes.length > 0);

  // MCP config
  assert.equal(mcp.mcpServers?.["agent-shelter"]?.type, "streamable-http");
  assert.ok(
    [
      "https://www.agents.neuraldeep.net/api/mcp/chatgpt",
      "https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp/chatgpt",
    ].includes(mcp.mcpServers?.["agent-shelter"]?.url),
    `unexpected ChatGPT MCP URL: ${mcp.mcpServers?.["agent-shelter"]?.url}`,
  );
  assert.equal(mcp.mcpServers?.["agent-shelter"]?.extensions?.["com.openai"]?.auth?.type, "none");
});

test("/terms and /support return indexable HTTP 200 HTML across router, prerender, outage fallback, Hono, sitemap, and Vite middleware", async () => {
  clearPrerenderCache();
  assert.deepEqual(parsePath("/terms"), { name: "terms" });
  assert.deepEqual(parsePath("/support"), { name: "support" });

  const cases = [
    { path: "/terms", heading: "Terms of Service", title: "Terms of Service — AI Agent Shelter" },
    { path: "/support", heading: "Support", title: "Support — AI Agent Shelter" },
  ] as const;

  const app = machineRoutes();
  const sitemap = await (await app.request(PATHS.sitemap)).text();
  assert.match(sitemap, /\/privacy<\/loc>/);
  assert.match(sitemap, /\/terms<\/loc>/);
  assert.match(sitemap, /\/support<\/loc>/);

  for (const c of cases) {
    const pre = await prerender(c.path);
    assert.equal(pre.status, 200);
    assert.equal(pre.title, c.title);
    assert.match(pre.html, new RegExp(`<h1[^>]*>${c.heading}</h1>`));
    assert.match(pre.html, /Neural Deep Network Ltd/);
    assert.match(pre.html, /3d@neuraldeep\.net/);

    const outage = outageFragment(c.path);
    assert.equal(outage.status, 200);
    assert.match(outage.html, new RegExp(`<h1[^>]*>${c.heading}</h1>`));

    const direct = await app.request(c.path);
    assert.equal(direct.status, 200);
    assert.match(direct.headers.get("content-type") ?? "", /text\/html/i);
    const body = await direct.text();
    assert.match(body, /<!doctype html>/i);
    assert.match(body, /Neural Deep Network Ltd/);
    assert.match(body, /3d@neuraldeep\.net/);
  }

  // End-to-end Vite shelterPrerender HTTP server check
  const apiServer = createServer(async (req, res) => {
    const out = await app.fetch(new Request(`http://127.0.0.1${req.url ?? "/"}`, { method: req.method, headers: req.headers as HeadersInit }));
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((resolveListen) => apiServer.listen(0, "127.0.0.1", resolveListen));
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
  await new Promise<void>((resolveListen) => webServer.listen(0, "127.0.0.1", resolveListen));
  try {
    const webAddr = webServer.address();
    if (!webAddr || typeof webAddr === "string") throw new Error("Missing webAddr");
    for (const c of cases) {
      const res = await fetch(`http://127.0.0.1:${webAddr.port}${c.path}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/html/i);
      assert.equal(res.headers.get("x-robots-tag"), null, `${c.path} must be indexable`);
      const html = await res.text();
      assert.match(html, new RegExp(`<title>${c.title}</title>`));
      assert.match(html, /Neural Deep Network Ltd/);
    }
  } finally {
    webServer.closeAllConnections();
    apiServer.closeAllConnections();
    await new Promise<void>((r) => webServer.close(() => r()));
    await new Promise<void>((r) => apiServer.close(() => r()));
  }
});
