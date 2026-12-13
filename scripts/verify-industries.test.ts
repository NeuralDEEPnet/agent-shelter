import assert from "node:assert/strict";
import { test } from "node:test";
import { industries } from "../src/lib/industries";
import { parsePath } from "../src/lib/router";
import { prerender } from "../src/api/services/prerender";

test("industry URLs agree in the client and the crawler response", async () => {
  assert.equal(new Set(industries.map(p => p.slug)).size, 5);
  for (const page of industries) {
    const path = "/industries/" + page.slug;
    assert.deepEqual(parsePath(path), { name: "industry", slug: page.slug });
    const result = await prerender(path);
    assert.equal(result.status, 200);
    assert.equal(new URL(result.canonical).pathname, path);
    assert.ok(result.html.includes(page.title));
    assert.ok(page.examples.length >= 13);
    for (const item of page.examples) {
      assert.match(item.path, /^\/r\//);
      assert.ok(result.html.includes(item.title));
    }
  }
  assert.equal(parsePath("/industries/unknown").name, "not-found");
  assert.equal((await prerender("/industries/unknown")).status, 404);
});
