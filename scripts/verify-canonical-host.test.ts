import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CANONICAL_ORIGIN, canonicalOrigin } from "../src/lib/canonical-origin";

test("Adaptive and shelter hosts map to the one canonical host; an override wins; local dev keeps its origin", () => {
  assert.equal(CANONICAL_ORIGIN, "https://www.agents.neuraldeep.net");
  for (const host of ["https://agent-shelter-neuraldeepnet.on.adaptive.ai", "https://agent-shelter-neuraldeepnet.adaptive.ai", "https://agents.neuraldeep.net", "https://www.agents.neuraldeep.net"]) {
    assert.equal(canonicalOrigin(host, undefined), CANONICAL_ORIGIN, host);
  }
  assert.equal(canonicalOrigin("http://localhost:5173", undefined), "http://localhost:5173");
  assert.equal(canonicalOrigin("https://agent-shelter-neuraldeepnet.on.adaptive.ai", "https://example.test/path"), "https://example.test");
  assert.equal(canonicalOrigin("https://agent-shelter-neuraldeepnet.on.adaptive.ai", "not a url"), CANONICAL_ORIGIN);
});

test("static HTML and the outage fallback name the canonical host, never the Adaptive host", async () => {
  const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const tag of [/<link rel="canonical" href="([^"]+)"/, /<meta property="og:url" content="([^"]+)"/]) {
    const m = tag.exec(index);
    assert.ok(m, `missing ${tag}`);
    assert.equal(m[1], `${CANONICAL_ORIGIN}/`);
  }
  assert.doesNotMatch(index, /on\.adaptive\.ai/);

  const { outageFragment } = await import("../vite.prerender-plugin");
  assert.equal(outageFragment("/").canonical, `${CANONICAL_ORIGIN}/`);
  assert.equal(outageFragment("/market").canonical, `${CANONICAL_ORIGIN}/market`);
  assert.equal(outageFragment("/privacy").canonical, `${CANONICAL_ORIGIN}/privacy`);
});
