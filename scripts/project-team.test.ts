import test from "node:test";
import assert from "node:assert/strict";
import { acceptTeam, BRIEF_LIMIT, clearTeam, HANDOFF_LIMIT, loadTeam, newTeamProject, nextHandoff, remainingTeamRoles, runTeam, saveTeam, teamDossier, teamPrompt, teamStages, validateTeamProject } from "../src/lib/project-team";
import {employeeFor} from "../src/lib/design-assignment";

const project = () => newTeamProject("Develop a PETG enclosure within 180 mm cube.");
const all = () => remainingTeamRoles(project());
const signal = () => new AbortController().signal;
const quiet = () => {};

test("all maximum handoff prompts fit, retain original constraints and prohibit spending", () => {
  for (let i=0;i<teamStages.length;i++) {
    const prompt=teamPrompt("a".repeat(BRIEF_LIMIT),i,i ? "b".repeat(HANDOFF_LIMIT):null);
    assert.ok(prompt.length<=2000);
    assert.ok(prompt.includes("a".repeat(BRIEF_LIMIT)));
    assert.ok(prompt.includes("Do not spend money"));
  }
  assert.throws(()=>teamPrompt("a",1,"b".repeat(HANDOFF_LIMIT+1)));
});
test("four ordered free calls, exact resident, complete evidence trail, explicit acceptance",async t=>{
  const calls:string[]=[];
  const mock=t.mock.method(globalThis,"fetch",async (url:string,opts:RequestInit)=>{
    const stage=teamStages[calls.length];
    const slug=employeeFor(stage.role).slug;
    assert.equal(url,"/api/mpp/ask/"+slug);
    assert.equal(opts.redirect,"error");
    const q=JSON.parse(String(opts.body)).question;
    if(calls.length) assert.ok(q.includes(calls.at(-1)));
    const answer="Draft "+stage.role;
    calls.push(answer);
    return Response.json({resident:{slug},answer});
  });
  const result=await runTeam(project(),all(),signal(),quiet);
  assert.equal(mock.mock.callCount(),4);
  assert.equal(result.stop,"complete");
  assert.equal(result.project.accepted,false);
  assert.equal(result.project.results.length,4);
  const accepted=acceptTeam(result.project);
  assert.ok(teamDossier(accepted).includes("Accepted planning dossier"));
  assert.ok(teamDossier(accepted).includes("No physical or CAD verification performed"));
  assert.ok(teamDossier(accepted).includes("Handoff used:"));
  assert.throws(()=>acceptTeam(project()));
});
test("long response is preserved; edited handoff resumes without repeating",async t=>{
  const long="x".repeat(HANDOFF_LIMIT+1);
  let count=0;
  t.mock.method(globalThis,"fetch",async (url:string)=>{
    const role=teamStages[count++].role;
    assert.equal(url,"/api/mpp/ask/"+employeeFor(role).slug);
    return Response.json({resident:{slug:employeeFor(role).slug},answer:count===1?long:"short draft"});
  });
  const paused=await runTeam(project(),all(),signal(),quiet);
  assert.equal(paused.stop,"handoff");
  assert.equal(count,1);
  assert.equal(nextHandoff(paused.project),long);
  const finished=await runTeam({...paused.project,handoff:"edited handoff"},all(),signal(),quiet);
  assert.equal(finished.stop,"complete");
  assert.equal(count,4);
  assert.equal(finished.project.results[0].answer,long);
  assert.equal(finished.project.results[1].input,"edited handoff");
});
for (const status of [429,402,503,200]) test("halts at "+status+" without retry or skipping",async t=>{
  let count=0;
  t.mock.method(globalThis,"fetch",async ()=>{
    if(++count===1)return Response.json({resident:{slug:all()[0]},answer:"short"});
    return Response.json({resident:{slug:"wrong"},answer:"wrong"},{status});
  });
  const result=await runTeam(project(),all(),signal(),quiet);
  assert.equal(result.stop,"failed");
  assert.equal(result.project.results.length,1);
  assert.equal(count,2);
});
test("unavailable or cancelled run sends no requests",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected");});
  const controller=new AbortController();controller.abort();
  assert.equal((await runTeam(project(),all(),controller.signal,quiet)).stop,"cancelled");
  assert.equal((await runTeam(project(),[],signal(),quiet)).stop,"unavailable");
  assert.equal(mock.mock.callCount(),0);
});
test("cancel between stages preserves completed work",async t=>{
  const controller=new AbortController();
  const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({resident:{slug:all()[0]},answer:"short"}));
  const result=await runTeam(project(),all(),controller.signal,(p)=>{if(p.results.length===1)controller.abort();});
  assert.equal(result.stop,"cancelled");
  assert.equal(result.project.results.length,1);
  assert.equal(mock.mock.callCount(),1);
});
test("local save and restore validates order and accepted status",()=>{
  const data=new Map<string,string>();
  const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)} as unknown as Storage;
  saveTeam(storage,project());assert.deepEqual(loadTeam(storage),project());
  assert.equal(validateTeamProject({...project(),accepted:true}),null);
  assert.equal(validateTeamProject({...project(),results:[{role:"cad",answer:"x",input:null}]}),null);
  assert.equal(validateTeamProject({...project(),handoff:"unsolicited"}),null);
  clearTeam(storage);assert.equal(loadTeam(storage),null);
});
