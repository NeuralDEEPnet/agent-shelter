import assert from "node:assert/strict";
import { test } from "node:test";
import { shelterExamples } from "../src/lib/shelter-examples";
import { filterExamples } from "../src/lib/filter-examples";

test("catalog filters preserve the complete list and find every title", () => {
  assert.deepEqual(filterExamples(shelterExamples, "  ", ""), shelterExamples);
  for (const item of shelterExamples) {
    assert.ok(filterExamples(shelterExamples, item.title, item.group).includes(item));
  }
});

test("case, punctuation, dimensions and combined filters", () => {
  const find = (q: string, group = "") => filterExamples(shelterExamples, q, group).map(x => x.title);
  assert.ok(find("FORKLIFT   sensor").includes("Sensor housing envelope"));
  assert.ok(find("heat set M3").includes("Heat-set insert spacing"));
  assert.ok(find("create_workflow").includes("Plan a design handoff"));
  assert.deepEqual(find("sensor", "Marine"), []);
  assert.deepEqual(find("###"), []);
  assert.ok(!find("11").includes("Sensor housing envelope"));
  assert.deepEqual(find("unmatchedzzzz"), []);
});
