// Offline renderer & security proofs for Kaizen 2026-W50:
// One-Click "Try Resident Live" Inline Drawer + Copyable Secret-Free MCP Config Snippet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ResidentCard } from "../src/components/shelter/resident-card";
import {
  McpConfigSnippetPanel,
  TryResidentLiveDrawer,
} from "../src/components/shelter/try-resident-drawer";
import {
  buildResidentByoMcpConfig,
  buildResidentClaudeCliCommand,
  buildResidentMcpConfig,
  buildResidentMcpSnippet,
  DEFAULT_SERVING_ORIGIN,
  sanitizeMcpOrigin,
} from "../src/lib/mcp-config";

const SECRET_LIKE_PATTERNS = [
  /sk_(live|test)_[A-Za-z0-9]+/i,
  /rk_(live|test)_[A-Za-z0-9]+/i,
  /AIza[0-9A-Za-z_-]{20,}/,
  /Bearer\s+[A-Za-z0-9._-]{12,}/i,
  /adp_live_[A-Za-z0-9_-]+/i,
  /pg_review_[A-Za-z0-9_-]+/i,
];

function renderWithQuery(node: ReturnType<typeof createElement>): string {
  const qc = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, node));
}

test("MCP config snippets target https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp and contain NO tokens or secrets", () => {
  assert.equal(DEFAULT_SERVING_ORIGIN, "https://agent-shelter-neuraldeepnet.on.adaptive.ai");

  const stdJson = buildResidentMcpConfig("minute");
  const stdParsed = JSON.parse(stdJson);
  assert.equal(stdParsed.mcpServers["shelter-minute"].type, "streamable-http");
  assert.equal(
    stdParsed.mcpServers["shelter-minute"].url,
    "https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp",
  );
  assert.equal(stdParsed.mcpServers["shelter-minute"].headers, undefined);
  assert.match(stdParsed.mcpServers["shelter-minute"].description, /<YOUR_QUESTION>/);

  const byoJson = buildResidentByoMcpConfig("minute");
  const byoParsed = JSON.parse(byoJson);
  assert.equal(
    byoParsed.mcpServers["shelter-minute"].url,
    "https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp",
  );
  assert.deepEqual(byoParsed.mcpServers["shelter-minute"].headers, {
    "X-Gemini-Api-Key": "<YOUR_GEMINI_API_KEY>",
  });

  const cli = buildResidentClaudeCliCommand("minute");
  assert.equal(
    cli,
    "claude mcp add --transport http shelter-minute https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp",
  );

  for (const fmt of ["json", "byo-json", "claude-cli"] as const) {
    const out = buildResidentMcpSnippet("dev-toolkit-mcp", fmt);
    for (const pat of SECRET_LIKE_PATTERNS) {
      assert.doesNotMatch(out, pat, `Format ${fmt} must never contain real credentials`);
    }
  }
});

test("sanitizeMcpOrigin strips accidental URL credentials, query tokens, and fragments", () => {
  const dirty = "https://user:superSecretToken@agent-shelter-neuraldeepnet.on.adaptive.ai/path?token=abc123#frag";
  assert.equal(sanitizeMcpOrigin(dirty), "https://agent-shelter-neuraldeepnet.on.adaptive.ai");

  const snippet = buildResidentMcpConfig("minute/../evil", dirty);
  assert.ok(!snippet.includes("superSecretToken"));
  assert.ok(!snippet.includes("abc123"));
  assert.ok(!snippet.includes(".."));
});

test("ResidentCard exposes 'Try Resident Live' inline drawer trigger and MCP quick-copy button", () => {
  const html = renderToStaticMarkup(
    createElement(ResidentCard, {
      r: {
        slug: "minute",
        kind: "agent",
        name: "Minute",
        tagline: "Turns messy meeting notes into crisp decisions and owners.",
        status: "active",
        hirePriceCents: 2,
        walletCents: 140,
        paidCalls: 4,
        freeCalls: 11,
        earnedCents: 200,
        tools: [],
      },
    }),
  );

  assert.ok(html.includes("Try Resident Live"));
  assert.ok(html.includes('aria-expanded="false"'));
  assert.ok(html.includes('aria-controls="card-try-drawer-minute"'));
});

test("TryResidentLiveDrawer renders pre-filled live console + secret-free MCP snippet, and degrades safely when hibernating", () => {
  const liveHtml = renderWithQuery(
    createElement(TryResidentLiveDrawer, {
      resident: {
        slug: "dev-toolkit-mcp",
        name: "Dev Toolkit MCP",
        tagline: "JSON repair, cron, regex, diff",
        kind: "mcp",
        status: "active",
        tools: ["repair_json", "explain_cron"],
      },
    }),
  );

  assert.ok(liveHtml.includes("Live Inline Console // Dev Toolkit MCP"));
  assert.ok(liveHtml.includes("Run Live"));
  assert.ok(liveHtml.includes("Copy MCP Config"));
  assert.ok(liveHtml.includes("https://agent-shelter-neuraldeepnet.on.adaptive.ai/api/mcp"));
  assert.ok(liveHtml.includes("Zero secrets · placeholders only"));
  assert.ok(liveHtml.includes("dev-toolkit-mcp__&lt;tool&gt;"));

  const sleepingHtml = renderWithQuery(
    createElement(TryResidentLiveDrawer, {
      resident: {
        slug: "sleepy-bot",
        name: "Sleepy Bot",
        kind: "agent",
        status: "hibernated",
      },
    }),
  );

  assert.ok(sleepingHtml.includes("hibernating to preserve compute"));
  assert.ok(!sleepingHtml.includes("Run Live"));
  assert.ok(sleepingHtml.includes("Copy MCP Config"));

  const panelHtml = renderToStaticMarkup(
    createElement(McpConfigSnippetPanel, {
      slug: "minute",
      name: "Minute",
    }),
  );
  assert.ok(panelHtml.includes("MCP JSON"));
  assert.ok(panelHtml.includes("BYO Key JSON"));
  assert.ok(panelHtml.includes("Claude CLI"));
});
