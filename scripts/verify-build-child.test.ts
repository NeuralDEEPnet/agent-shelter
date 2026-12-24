import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { BuildInterruptedError, createBuildChildRunner } from "./build-child.mjs";

test("cancelling a staged build terminates its active child before cleanup can continue", async () => {
  const signalTarget = new EventEmitter();
  let child: ReturnType<typeof spawn> | undefined;
  const runner = createBuildChildRunner({
    signalTarget,
    spawnChild: (...args) => {
      child = spawn(...args);
      return child;
    },
    killGraceMs: 50,
  });

  try {
    const work = runner.run(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    signalTarget.emit("SIGTERM");

    await assert.rejects(work, (error: unknown) => error instanceof BuildInterruptedError && error.signal === "SIGTERM");
    assert.ok(child);
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      "the build child must have exited before the runner rejects",
    );
    assert.equal(runner.interruptedSignal, "SIGTERM");
  } finally {
    runner.dispose();
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
});
