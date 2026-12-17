import { test } from "node:test";
import assert from "node:assert/strict";
import { euroCents, prepareDesign, threeDjPromptUrl } from "../src/lib/design-plan";
import { industries } from "../src/lib/industries";

test("incomplete or invalid estimates never default to zero", () => {
  for (const raw of ["", " ", "NaN", "-1", "1.222", "1e2", "1,000.00", "99999999"]) {
    assert.equal(euroCents(raw), null);
  }
  assert.equal(euroCents("0"), 0);
  assert.equal(euroCents("12,5"), 1250);
});

for (const guide of industries) test(guide.slug + " staged handoff", () => {
  const brief = guide.examples[0].prompt;
  const start = prepareDesign(guide, brief, " ", "0", "");
  assert.equal(start.total, null);
  assert.equal(start.model, "");
  assert.ok(start.concept.includes(brief));
  const plan = prepareDesign(guide, brief, "View B, 90 mm PETG", "1.10", "2,20");
  assert.equal(plan.total, 330);
  assert.ok(plan.model.includes("View B, 90 mm PETG"));
  assert.ok(plan.model.includes(brief));
  assert.ok(!plan.model.includes("€3.30"));
});

import { enclosureInput } from "../src/api/industrialProfiles";
import { enclosureJob } from "../src/api/industrialProviders";

for (const guide of industries) test(guide.slug + " simulated enclosure gateway", async () => {
  const calls: string[] = [];
  const input = enclosureInput.parse({
    profile: guide.slug === "forklift-automation" ? "forklift" : guide.slug,
    coreMm: [80,55,28], printerMm: [180,180,180], bayMm: [110,70,45], preset: "ren"
  });
  const result = await enclosureJob(input, "synthetic-" + guide.slug, async (op, args) => {
    calls.push(op);
    if (op === "brief") {
      assert.match(String(args.prompt), /80 x 55 x 28/);
      assert.equal(args.code, undefined);
      return { enhancedPrompt: "Mock enclosure study" };
    }
    return {
      valid: true, syntaxValid: true,
      buildValidation: { state: "passed", printCheckSummary: { closed: true, minWallMm: 2.4 } },
      measuredGeometry: { bodyCount: 1, sizeMm: [80,55,28], volumeMm3: 25000,
        effectiveParams: { Width: 80, Depth: 55, Height: 28 } }
    };
  });
  assert.deepEqual(calls, ["cad", "brief"]);
  assert.equal(result.testOnly, true);
  assert.equal(result.fits, true);
  assert.equal(result.designBrief?.enhancedPrompt, "Mock enclosure study");
});

test("the 3DJ stage link carries the CAD prompt and runs nothing", () => {
  const prompt = "Sensor housing envelope\n\n60 x 40 x 25 mm, PETG, M3 inserts";
  const url = new URL(threeDjPromptUrl(prompt));
  assert.equal(url.origin + url.pathname, "https://www.3dj.app/workspace");
  assert.equal(url.searchParams.get("prompt"), prompt);
  assert.equal(url.searchParams.get("from"), "agent-shelter");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["from", "prompt"]);
  assert.equal(threeDjPromptUrl("   "), "https://www.3dj.app/workspace");
  const long = new URL(threeDjPromptUrl("é".repeat(2100))).searchParams.get("prompt");
  assert.equal(long?.length, 2000);
});
