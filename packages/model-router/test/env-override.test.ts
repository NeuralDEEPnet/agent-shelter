import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POLICY, route, routeChain } from "../src/index.ts";

describe("AIBEING_MODEL_CHAT / AIBEING_MODEL_EVAL override", () => {
  it("defaults when nothing is set", () => {
    const chat = route("chat", { env: {} });
    assert.equal(chat.source, "default");
    assert.equal(chat.model, POLICY.chat.model);
    assert.notEqual(chat.model, route("eval", { env: {} }).model);
    assert.deepEqual(chat.chain, [POLICY.chat.model, ...POLICY.chat.fallbacks]);
  });

  it("an override wins, keeps the default as a fallback, and is trimmed", () => {
    const over = route("chat", { env: { AIBEING_MODEL_CHAT: " vendor/custom-model " } });
    assert.equal(over.model, "vendor/custom-model");
    assert.equal(over.source, "env");
    assert.equal(over.chain[0], "vendor/custom-model");
    assert.ok(over.fallbacks.includes(POLICY.chat.model));
    assert.ok(!over.fallbacks.includes("vendor/custom-model"));
    const evalOver = route("eval", { env: { AIBEING_MODEL_EVAL: "vendor/cheap" } });
    assert.equal(evalOver.model, "vendor/cheap");
    assert.ok(evalOver.fallbacks.includes(POLICY.eval.model));
  });

  it("blank, multi-token and plan-only overrides are ignored", () => {
    assert.equal(route("chat", { env: { AIBEING_MODEL_CHAT: "   " } }).source, "default");
    assert.equal(route("chat", { env: { AIBEING_MODEL_CHAT: "two words" } }).source, "default");
    const planOnly = route("chat", { env: { AIBEING_MODEL_CHAT: "anthropic/claude-opus-5" } });
    assert.equal(planOnly.source, "default");
    assert.equal(planOnly.model, POLICY.chat.model);
  });

  it("only chat and eval can be overridden, and never the think phase", () => {
    assert.equal(route("classify", { env: { AIBEING_MODEL_CHAT: "vendor/x" } }).source, "default");
    assert.equal(route("chat", { phase: "think", env: { AIBEING_MODEL_CHAT: "vendor/x" } }).source, "default");
    assert.deepEqual(routeChain("plan", { phase: "think" }), routeChain("plan"));
  });
});
