import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeskClipChallenge } from "../src/components/shelter/desk-clip-challenge";
import {
  installResizeObserverErrorGuard,
  isBenignResizeObserverError,
} from "../src/lib/chunk-load";
import { deskClipBrief, deskClipTeam, parseDeskClipBrief } from "../src/lib/desk-clip";

test("desk clip remix accepts only exact briefs with valid millimetres", () => {
  for (const [desk, cord] of [[28, 6], [18.5, 3.8], [100, 25], [5, 1]]) {
    const brief = deskClipBrief(desk, cord);
    assert.ok(brief);
    assert.deepEqual(parseDeskClipBrief(brief), { desk, cord });
    assert.equal(parseDeskClipBrief(brief + " My client is private."), null);
    assert.equal(parseDeskClipBrief(brief.replace("PETG", "PLA")), null);
  }
  for (const bad of [0, -1, 0.01, 2.45, 1000, NaN, Infinity]) {
    assert.equal(deskClipBrief(bad, 6), null);
    assert.equal(deskClipBrief(28, bad), null);
  }
});

test("desk clip team preserves step order and never labels unrelated residents as specialists", () => {
  const forge = { slug: "forge-neural-deep-idea-to-production-age" };
  const reviewer = { slug: "printready-neural-deep-prototype-reviewe" };
  assert.deepEqual(deskClipTeam([reviewer, forge]), [forge.slug, reviewer.slug]);
  assert.equal(deskClipTeam([reviewer, { slug: "another-forge" }]), null);
  assert.equal(deskClipTeam([forge]), null);
});

test("shared dimensions render in editable fields and do not initiate work", () => {
  const render = (teamAvailable: boolean, dailyLimit: number) => renderToStaticMarkup(
    createElement(DeskClipChallenge, {
      teamAvailable, dailyLimit, clip: { desk: 21.3, cord: 5.4 },
      onPrepare: () => assert.fail("preparing a brief requires submission"),
    }),
  );
  const markup = render(true, 5);
  assert.match(markup, /Remix this cable clip/);
  assert.match(markup, /value="21.3"/);
  assert.match(markup, /value="5.4"/);
  assert.match(markup, /Forge drafts/);
  assert.match(markup, /PrintReady/);
  assert.match(markup, /Prepare my brief/);
  assert.doesNotMatch(markup, /href=|action=|name=|\?q=/);
  const offline = render(false, 0);
  assert.doesNotMatch(offline, /Forge|PrintReady|two free asks/);
  assert.match(offline, /above the current daily limit/);
});

test("ResizeObserver loop guard suppresses only benign W3C loop notifications and lets real errors propagate", () => {
  assert.equal(
    isBenignResizeObserverError("ResizeObserver loop completed with undelivered notifications."),
    true,
  );
  assert.equal(
    isBenignResizeObserverError(new Error("ResizeObserver loop limit exceeded")),
    true,
  );
  assert.equal(
    isBenignResizeObserverError(new TypeError("Cannot read properties of undefined")),
    false,
  );

  const target = new EventTarget();
  const propagated: string[] = [];
  const dispose = installResizeObserverErrorGuard(target);
  target.addEventListener("error", (ev) => {
    propagated.push((ev as Event & { message?: string }).message ?? "unknown");
  });

  const benign = Object.assign(new Event("error", { cancelable: true }), {
    message: "ResizeObserver loop completed with undelivered notifications.",
  });
  target.dispatchEvent(benign);
  assert.equal(benign.defaultPrevented, true);
  assert.deepEqual(propagated, []);

  const real = Object.assign(new Event("error", { cancelable: true }), {
    message: "ReferenceError: missingSymbol is not defined",
  });
  target.dispatchEvent(real);
  assert.equal(real.defaultPrevented, false);
  assert.deepEqual(propagated, ["ReferenceError: missingSymbol is not defined"]);

  dispose();
});
