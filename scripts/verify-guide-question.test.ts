import { test } from "node:test";
import assert from "node:assert/strict";
import { industries } from "../src/lib/industries";
import { guideQuestion, guideQuestionLink } from "../src/lib/guide-question";

test("each industry sample opens a unique editable draft for its own resident", () => {
  const links = new Set<string>();
  for (const guide of industries) {
    for (const item of guide.examples) {
      const link = guideQuestionLink(item);
      assert.match(link, /^\/r\/[a-z0-9-]+\?example=[a-z0-9-]+#ask$/);
      assert.ok(!links.has(link), link);
      links.add(link);
      const url = new URL(link, "https://example.org");
      const slug = url.pathname.slice(3);
      assert.equal(guideQuestion(slug, url.search), item.prompt);
      assert.equal(guideQuestion("other", url.search), "");
      assert.equal(guideQuestion(slug, url.search + "&example=extra"), "");
    }
  }
  assert.ok(links.size >= 65);
});

test("unknown queries cannot supply message text", () => {
  for (const query of ["", "?question=hello", "?example=send%20money", "?example=__proto__"]) {
    assert.equal(guideQuestion("minute", query), "");
  }
});
