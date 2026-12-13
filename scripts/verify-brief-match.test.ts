import { test } from "node:test";
import assert from "node:assert/strict";
import { matchBrief, handoff } from "../src/lib/brief-match";
import { industries, industryBySlug } from "../src/lib/industries";

test("brief matching stays inside the guide and avoids duplicate profiles", () => {
  for (const guide of industries) {
    assert.deepEqual(matchBrief(guide, " 123 !!!"), []);
    const found = matchBrief(guide, guide.examples.map(e => e.title).join(" "));
    assert.ok(found.length > 0 && found.length <= 3);
    assert.equal(new Set(found.map(r => r.item.path)).size, found.length);
    assert.ok(found.every(r => guide.examples.includes(r.item)));
  }
});
test("alternate vocabulary and handoff order", () => {
  const guide = industryBySlug("forklift-automation")!;
  const brief = "Ar jutiklio korpusas tilps į krautuvo nišą?";
  assert.equal(matchBrief(guide, brief)[0].item.title, "Sensor housing envelope");
  const draft = handoff(guide, brief);
  assert.ok(draft.includes(brief));
  assert.match(draft, /SketchMonkey.*Review —.*3D DJ/s);
});
