import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/api/db";
import { readAccountProject, writeAccountProject, removeAccountProject, roleId, normalizeProject, validRevision } from "../src/api/services/workforce-projects";
import { getMyWorkforceProject, saveMyWorkforceProject, removeMyWorkforceProject } from "../src/api/procedures.workforce";
const a = "workforce-test-" + randomUUID(), b = "workforce-test-" + randomUUID();
const project = {brief:"Lamp",changes:"",draft:{answer:"PETG",changes:"",version:1},accepted:true};
after(async () => { await db.workforceProject.deleteMany({where:{userId:{in:[a,b]}}}); await db.user.deleteMany({where:{id:{in:[a,b]}}}); await db.$disconnect(); });

test("account project isolation and optimistic update/delete", async () => {
  await db.user.createMany({data:[{id:a},{id:b}]});
  const first = await writeAccountProject(a,"design",project,null);
  assert.ok(first);
  assert.deepEqual((await readAccountProject(a,"design"))?.project,project);
  assert.equal(await readAccountProject(b,"design"),null);
  assert.equal(await writeAccountProject(b,"design",project,first.revision),null);
  assert.equal(await removeAccountProject(b,"design",first.revision),false);
  assert.equal(await writeAccountProject(a,"design",project,null),null);
  const next = await writeAccountProject(a,"design",{...project,brief:"Updated lamp"},first.revision);
  assert.ok(next);
  assert.notEqual(next.revision,first.revision);
  assert.equal(await writeAccountProject(a,"design",project,first.revision),null);
  assert.equal(await removeAccountProject(a,"design",first.revision),false);
  assert.equal(await removeAccountProject(a,"design",next.revision),true);
  const third = await writeAccountProject(a,"design",project,null);
  assert.ok(third);
  assert.notEqual(third.revision, first.revision);
  assert.equal(await removeAccountProject(a,"design",next.revision),false);
  assert.equal(await readAccountProject(a,"print"),null);
});

test("competing first saves and updates permit only one winner", async () => {
  const first = await Promise.all([writeAccountProject(a,"cad",project,null),writeAccountProject(a,"cad",project,null)]);
  assert.equal(first.filter(Boolean).length,1);
  const revision = first.find(Boolean)!.revision;
  const next = await Promise.all([writeAccountProject(a,"cad",project,revision),writeAccountProject(a,"cad",project,revision)]);
  assert.equal(next.filter(Boolean).length,1);
});

test("validate roles and payload, reject missing revision and anonymous RPCs", async () => {
  assert.equal(roleId("fake"),null);
  assert.equal(normalizeProject("design",{...project,accepted:"yes"}),null);
  assert.equal(validRevision(undefined),false);
  assert.equal((await getMyWorkforceProject({role:"design"})).ok,false);
  assert.equal((await saveMyWorkforceProject({role:"design",project,expectedRevision:null})).ok,false);
  assert.equal((await removeMyWorkforceProject({role:"design",expectedRevision:randomUUID()})).ok,false);
});
