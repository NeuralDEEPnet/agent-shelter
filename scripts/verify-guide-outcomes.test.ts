import { test } from "node:test";
import assert from "node:assert/strict";
import { guideOutcome, guideQuestionLink, guideTotals } from "../src/lib/guide-question";
import { industries } from "../src/lib/industries";

test("industry attribution retains only allowlisted dimensions for every guide", () => {
  for (const guide of industries) {
    for (const item of guide.examples) {
      const slug = item.path.slice(3);
      const id = new URL(guideQuestionLink(item), "https://example.org").searchParams.get("example");
      assert.equal(guideOutcome(slug, id, " " + item.prompt, true), guide.slug + ":sample:ok");
      const edited = guideOutcome(slug, id, "confidential draft", false);
      assert.equal(edited, guide.slug + ":edited:failed");
      assert.ok(edited && edited.length <= 40);
      for (const bad of [null, undefined, {}, [id], "unknown", "x".repeat(200)]) {
        assert.equal(guideOutcome(slug, bad, item.prompt, true), undefined);
      }
      assert.equal(guideOutcome("other", id, item.prompt, true), undefined);
    }
  }
});

test("guide counts isolate requests from paid hires, normal asks and malformed data", () => {
  const step = { event: "guide_ask", door: "web", outcome: "automotive:edited:ok", count: 2 };
  const rows = guideTotals([step, { ...step, outcome: "automotive:sample:failed", count: 1 },
    { ...step, event: "ask" }, { ...step, event: "hire" }, { ...step, door: "mcp" },
    { ...step, outcome: "automotive:edited:ok:extra" }]);
  assert.deepEqual(rows.find(r => r.guide === "Automotive"), { guide: "Automotive", submitted: 3, answered: 2, edited: 2 });
  assert.equal(rows.reduce((n, r) => n + r.submitted, 0), 3);
});
