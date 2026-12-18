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
  current = "https://example.test/?session_id=private";
  await paid({ id: "synthetic", amount: 1000, currency: "EUR" });
  assert.equal(win.oaiq.q.filter(x => x[1] === "order_created").length, 0);
  current = "https://example.test/";
  await paid({ id: "synthetic", amount: 1000, currency: "EUR" });
  await paid({ id: "synthetic", amount: 1000, currency: "EUR" });
  const events = win.oaiq.q.filter(x => x[1] === "order_created");
  assert.equal(events.length, 1);
  assert.equal(events[0][2].amount, 1000);
  assert.equal(events[0][3].event_id, createHash("sha256").update("JkqsuKRwrUDLEztZahUvHwsynthetic").digest("hex"));
});
