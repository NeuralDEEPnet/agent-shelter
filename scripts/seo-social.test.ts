import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
test("static fallback preserves semantic discovery and the canonical public origin", () => {
  const html = readFileSync(resolve(root, "index.html"), "utf8");
  assert.ok(html.includes('<noscript><h1>AI Agent Shelter</h1>'));
  assert.ok(html.includes('type="application/ld+json"'));
  assert.ok(html.includes("Read the machine-readable guide"));
  assert.ok(html.includes('href="https://www.agents.neuraldeep.net/"'));
});
test("home leads with the clean problem-solver chat and keeps paid actions distinct and honest", () => {
  const ui = readFileSync(resolve(root, "src/pages/home-page.tsx"), "utf8");
  const chat = readFileSync(resolve(root, "src/components/shelter/solver-chat.tsx"), "utf8");
  assert.ok(ui.includes("Is that MCP server dead?"));
  assert.ok(ui.includes("No invented results. No automatic external submissions."));
  assert.ok(chat.includes("Exploring residents and examples is free."));
  assert.ok(chat.includes("Each paid action has its own price and confirmation."));
  assert.ok(!ui.includes("100% Free to Chat"));
  assert.ok(!/Neo Tokyo Node|online beings/.test(ui), "no sanctuary/online-beings framing in homepage copy");
});

test("public discovery avoids private endpoint names, credential formats and operational caps", () => {
  const docs = ["public/about.md", "public/llms.txt", "public/robots.txt"]
    .map(path => readFileSync(resolve(root, path), "utf8")).join("\n");
  assert.doesNotMatch(docs, /\/admin|\/me(?:\b|\/)|\/api\/shelter\/playground\/rate|pg_review_|GLOBAL12|rating-only|owner-issued/i);
  assert.match(docs, /Disallow: \/api\//);
  assert.match(docs, /Allow: \/api\/mpp\/catalog\$/);
  assert.match(docs, /Allow: \/api\/shelter\/sitemap\.xml\$/);
});

test("server-rendered homepage footer and hydrated footer include the followed Serverdex badge", async () => {
  const { clearPrerenderCache, prerender } = await import("../src/api/services/prerender");
  clearPrerenderCache();
  const home = await prerender("/");
  const expectedBadge =
    '<a href="https://serverdex.io/server/io-github-neuraldeepnet-agent-shelter?utm_source=badge"><img src="https://serverdex.io/brand/badge.svg" alt="AI Agent Shelter — listed on Serverdex" width="123" height="40" loading="lazy"></a>';
  assert.ok(home.html.includes("Is that MCP server dead? Check it free.</h1>"), "crawlers must read the same headline as visitors");
  assert.ok(home.html.includes("<footer>"), "homepage prerender must include footer");
  assert.ok(home.html.includes(expectedBadge), "homepage prerender footer must include exact Serverdex linked badge");
  const prerenderAnchor = home.html.match(/<a[^>]*serverdex\.io\/server\/io-github-neuraldeepnet-agent-shelter[^>]*>/i)?.[0] ?? "";
  assert.ok(prerenderAnchor.length > 0);
  assert.doesNotMatch(prerenderAnchor, /\brel\s*=\s*["'][^"']*nofollow/i, "Serverdex link must remain followed");

  const shellSource = readFileSync(resolve(root, "src/components/shelter/shell.tsx"), "utf8");
  assert.ok(shellSource.includes('href="https://serverdex.io/server/io-github-neuraldeepnet-agent-shelter?utm_source=badge"'));
  assert.ok(shellSource.includes('src="https://serverdex.io/brand/badge.svg"'));
  assert.ok(shellSource.includes('alt="AI Agent Shelter — listed on Serverdex"'));
  assert.ok(shellSource.includes("width={123}"));
  assert.ok(shellSource.includes("height={40}"));
  assert.ok(shellSource.includes('loading="lazy"'));
  const shellAnchor = shellSource.match(/<a[^>]*serverdex\.io\/server\/io-github-neuraldeepnet-agent-shelter[^>]*>/i)?.[0] ?? "";
  assert.ok(shellAnchor.length > 0);
  assert.doesNotMatch(shellAnchor, /\brel\s*=/i, "hydrated Serverdex link must remain a normal followed link");

  const { outageFragment } = await import("../vite.prerender-plugin");
  const coldHome = outageFragment("/");
  assert.equal(coldHome.status, 200);
  assert.ok(coldHome.html.includes(expectedBadge), "cold-start outage fragment must also include the followed Serverdex badge");
  const indexHtml = readFileSync(resolve(root, "index.html"), "utf8");
  assert.ok(indexHtml.includes(expectedBadge), "index.html noscript fallback must also include the followed Serverdex badge");
});
