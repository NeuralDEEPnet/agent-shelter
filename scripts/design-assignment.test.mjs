import test from "node:test";
import assert from "node:assert/strict";
import { assignment, askEmployee, employeeFor, employees } from "../src/lib/design-assignment.ts";

test("seven distinct live-catalog role bindings with role-specific examples and outputs", () => {
  assert.equal(employees.length, 7);
  for (const key of ["id", "slug", "output", "example", "brief"]) {
    assert.equal(new Set(employees.map(r => r[key])).size, 7);
  }
  assert.throws(() => employeeFor("../hire"));
});
for (const role of employees) {
  test(role.name + " supports the maximum brief and fresh pass", () => {
    const prompt = assignment(role.id, "a".repeat(1000), "b".repeat(400));
    assert.ok(prompt.length <= 2000);
    assert.ok(prompt.includes(role.brief));
    assert.ok(prompt.includes("Do not spend money"));
    assert.throws(() => assignment(role.id, " "));
    assert.throws(() => assignment(role.id, "a".repeat(1001)));
    assert.throws(() => assignment(role.id, "lamp", "b".repeat(401)));
  });
  test(role.name + " submits only to its free ask route", async t => {
    const mock = t.mock.method(globalThis, "fetch", async (url, opts) => {
      assert.equal(url, "/api/mpp/ask/" + role.slug);
      assert.equal(opts.redirect, "error");
      assert.equal(opts.method, "POST");
      assert.deepEqual(opts.headers, {"content-type": "application/json"});
      assert.deepEqual(JSON.parse(opts.body), {question: assignment(role.id, role.example, "PETG")});
      return Response.json({ resident: {slug: role.slug}, answer: "reviewable result" });
    });
    assert.equal(await askEmployee(role.id, role.example, "PETG", new AbortController().signal), "reviewable result");
    assert.equal(mock.mock.callCount(), 1);
  });
}
for (const [status, payload] of [[429, {}], [503, {}], [402, {}], [200, {answer: "wrong", resident: {slug:"other"}}], [200, {answer:" ", resident:{slug:employees[0].slug}}]]) {
  test("reject " + status + " " + JSON.stringify(payload) + " without retry or paid fallback", async t => {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json(payload, {status}));
    await assert.rejects(askEmployee("design", "lamp", "", new AbortController().signal));
    assert.equal(mock.mock.callCount(), 1);
  });
}
test("unknown role cannot send a request", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected call"); });
  await assert.rejects(askEmployee("unknown", "example", "", new AbortController().signal));
  assert.equal(mock.mock.callCount(), 0);
});
