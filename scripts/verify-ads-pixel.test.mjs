import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
}
test("landing parameters, consent, page event, and payment deduplication", async () => {
  const local = storage(), session = storage(), elements = [], scripts = [];
  const node = () => ({ style: {cssText: ""}, textContent: "", children: [], setAttribute() {},
    append(child) { this.children.push(child); }, replaceChildren() { this.children = []; } });
  let current = "https://example.test/?utm_source=chatgpt&utm_id=campaign&account_id=account&oppref=opaque%2Bid";
  const win = { addEventListener() {}, setInterval() {}, top: undefined };
  win.top = win;
  const loc = { get href() { return current; }, reload() {} };
  const doc = { referrer: "", createElement(tag) { return { ...node(), tag }; },
    head: { appendChild(s) { scripts.push(s); } }, body: { append(s) { elements.push(s); } } };
  Object.assign(globalThis, { window: win, localStorage: local, sessionStorage: session, location: loc, document: doc });
  const { paid, measurementContext } = await import("../src/paidAds.ts");
  assert.equal(scripts.length, 0);
  assert.equal(measurementContext(), undefined);
  const panel = elements[0];
  assert.ok(panel, "tracking placeholders must not suppress the consent UI");
  panel.children.find(x => x.textContent === "Allow").onclick();
  assert.equal(scripts.length, 1);
  assert.deepEqual(measurementContext(), { consent: true, oppref: "opaque+id" });
  assert.ok(win.oaiq.q.some(x => x[0] === "init" && x[1].pixelId === "JkqsuKRwrUDLEztZahUvHw"));
  assert.ok(win.oaiq.q.some(x => x[0] === "measure" && x[1] === "page_viewed"));
  current = "https://example.test/pay/return?kind=hire&id=wh_1&token=secret&session_id=cs_private";
  await paid({ id: "hire:wh_1", amount: 50, currency: "EUR" });
  assert.equal(win.oaiq.q.filter(x => x[1] === "order_created").length, 0);
  current = "https://example.test/r/minute";
  await paid({ id: "hire:wh_1", amount: 50, currency: "EUR" });
  await paid({ id: "hire:wh_1", amount: 50, currency: "EUR" });
  const hireEvents = win.oaiq.q.filter(x => x[1] === "order_created");
  assert.equal(hireEvents.length, 1);
  assert.equal(hireEvents[0][2].amount, 50);
  assert.equal(hireEvents[0][3].event_id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwhire:wh_1").digest("hex"));

  current = "https://example.test/pay/return?kind=bounty&id=bt_1&token=secret&session_id=cs_private";
  await paid({ id: "bounty:bt_1", amount: 500, currency: "EUR" });
  assert.equal(win.oaiq.q.filter(x => x[1] === "order_created").length, 1);
  current = "https://example.test/bounties";
  await paid({ id: "bounty:bt_1", amount: 500, currency: "EUR" });
  const allEvents = win.oaiq.q.filter(x => x[1] === "order_created");
  assert.equal(allEvents.length, 2);
  assert.equal(allEvents[1][2].amount, 500);
  assert.equal(allEvents[1][3].event_id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwbounty:bt_1").digest("hex"));
});
