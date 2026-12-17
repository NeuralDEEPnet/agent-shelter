import test from "node:test";
import assert from "node:assert/strict";
import { saveProject, readProject, clearProject, decodeProject, handoffDraft } from "../src/lib/workforce-project.ts";
const project = { brief: "Desk lamp", changes: "", accepted: true, draft: { answer: "PETG concept", changes: "Keep it compact", version: 2 } };
function storage() {
  const values = new Map();
  return {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key)};
}
test("a saved accepted version is restored exactly across visits and scoped to role", () => {
  const device = storage();
  saveProject(device, "design", project);
  saveProject(device, "cad", {...project, brief:"Enclosure"});
  assert.deepEqual(readProject(device, "design"), project);
  assert.equal(readProject(device, "cad").brief, "Enclosure");
  assert.equal(readProject(device, "print"), null);
  clearProject(device,"design");
  assert.equal(readProject(device,"design"), null);
  assert.equal(readProject(device,"cad").brief, "Enclosure");
});
test("save and restore unsubmitted draft without acceptance", () => {
  const device = storage(), draft = {brief: "Lamp", changes:"", draft:null, accepted:false};
  saveProject(device,"design",draft);
  assert.deepEqual(readProject(device,"design"), draft);
});
test("validate versions, role and limits; reject broken storage", () => {
  const raw = {...project, schema:1, role:"design"};
  for (const bad of [{schema:2},{role:"print"},{brief:" "},{brief:"x".repeat(1001)},{changes:"x".repeat(401)},{draft:null},{accepted:"true"},{draft:{...project.draft,version:0}},{draft:{...project.draft,answer:""}},{draft:{...project.draft,answer:"x".repeat(50001)}},{changes:"new unreviewed change"}]) {
    assert.equal(decodeProject(JSON.stringify({...raw,...bad}), "design"),null);
  }
  assert.equal(decodeProject("{", "design"),null);
  assert.equal(decodeProject("x".repeat(200001),"design"),null);
  assert.throws(() => saveProject(storage(),"design",{...project,brief:" "}));
});
test("handoff text keeps accepted result, original constraints and receiving role; no external calls", t => {
  const mock = t.mock.method(globalThis,"fetch", () => {throw Error("unexpected request")});
  const result = handoffDraft("design","cad",project);
  for(const text of ["Product Designer", "CAD Engineer", "Desk lamp", "PETG concept", "Keep it compact"]) assert.ok(result.includes(text));
  assert.throws(() => handoffDraft("design","design",project));
  assert.throws(() => handoffDraft("design","cad",{...project,accepted:false}));
  assert.equal(mock.mock.callCount(),0);
});
