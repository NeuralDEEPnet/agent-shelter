import test from "node:test";
import assert from "node:assert/strict";
import { assignment, askDesigner, designer } from "../src/lib/design-assignment.ts";

test("the largest brief and fresh pass fit the free question limit", () => {
  assert.ok(assignment("a".repeat(1000), "b".repeat(400)).length <= 2000);
  assert.throws(() => assignment(" "));
  assert.throws(() => assignment("a".repeat(1001)));
  assert.throws(() => assignment("lamp", "b".repeat(401)));
});

test("only submit to the free SketchPilot route and preserve constraints", async t => {
  const mock = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "/api/mpp/ask/sketchpilot-neural-deep-design-director");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.method, "POST");
    assert.deepEqual(JSON.parse(opts.body), { question: assignment("lamp", "PETG") });
    return Response.json({ resident: { slug: designer }, answer: "concepts" });
  });
  assert.equal(await askDesigner("lamp", "PETG", new AbortController().signal), "concepts");
  assert.equal(mock.mock.callCount(), 1);
});

for (const [status, payload] of [[429, {}], [503, {}], [402, {}], [200, {answer: "wrong", resident: {slug:"other"}}], [200, {answer:" ", resident:{slug:designer}}]]) {
  test("reject " + status + " " + JSON.stringify(payload) + " without retry or paid fallback", async t => {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json(payload, {status}));
    await assert.rejects(askDesigner("lamp", "", new AbortController().signal));
    assert.equal(mock.mock.callCount(), 1);
  });
}
