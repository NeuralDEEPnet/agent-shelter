import test from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {ProjectTeam} from "../src/components/shelter/project-team";
import {remainingTeamRoles,newTeamProject} from "../src/lib/project-team";

test("team workspace renders four named specialists and privacy/free-quota notices",()=>{
  const html=renderToStaticMarkup(createElement(ProjectTeam,{liveSlugs:remainingTeamRoles(newTeamProject()),freeEnabled:true}));
  for(const name of ["SketchPilot","Forge","PrintReady","ShipList","Product brief","No wallet charge","without encryption","Text planning only","Run team · free"])assert.ok(html.includes(name),name);
  assert.match(html,/disabled[^>]*>Run team · free/);
  assert.match(html,/aria-label="Project stages"/);
});
test("unavailable workspace has an explicit status",()=>{
  const html=renderToStaticMarkup(createElement(ProjectTeam,{liveSlugs:[],freeEnabled:false}));
  assert.ok(html.includes("not available for free questions right now"));
  assert.match(html,/disabled[^>]*>Run team · free/);
});
