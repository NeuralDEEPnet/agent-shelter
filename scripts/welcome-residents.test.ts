import { test } from "node:test";
import assert from "node:assert/strict";
import { welcomeResidents } from "../src/lib/resident-search";

const entry = (slug: string, status = "active") => ({ slug, name: slug, status, tagline: "Design help", tools: ["cad_export"] });
const residents = [entry("audit-fixture"), entry("waiting", "screening"), entry("resting", "hibernated"), entry("one"), entry("two", "probation"), entry("three"), entry("four")];

test("introductions separate sleeping residents and never suggest screening or audit entries", () => {
  assert.deepEqual(welcomeResidents(residents, "Taking questions", "").map(r => r.slug), ["one", "two", "three"]);
  assert.deepEqual(welcomeResidents(residents, "Hibernating", "CAD export").map(r => r.slug), ["resting"]);
});
test("search filters the entire directory before the three-result limit", () => {
  assert.deepEqual(welcomeResidents(residents, "Taking questions", "four design"), [residents[6]]);
  assert.deepEqual(welcomeResidents(residents, "Taking questions", "resting"), []);
  assert.deepEqual(welcomeResidents([], "Hibernating", ""), []);
});
