import assert from "node:assert/strict";
import test from "node:test";
import { fitReport } from "../src/api/industrialProfiles";

test("automotive bay accepts exact decimal clearance and rejects undersize", () => {
  function check(height: number) {
    return fitReport({
      profile: "automotive",
      partMm: [94.2, 38.2, 5],
      printerMm: [180, 180, 180],
      bayMm: [95.8, height, 10],
      marginPerSideMm: [0.8, 0.8, 0],
    }, "trim");
  }

  assert.deepEqual(check(39.8).bayClearanceMm, [0, 0, 5]);
  assert.equal(check(39.8).fits, true);
  assert.equal(check(39.799999).fits, false);
  assert.ok((check(39.800001).bayClearanceMm?.[1] ?? 0) > 0);
});
