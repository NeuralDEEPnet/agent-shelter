import { spawn } from "node:child_process";

export class BuildInterruptedError extends Error {
  constructor(signal) {
    super(`Production build interrupted by ${signal}.`);
    this.name = "BuildInterruptedError";
    this.signal = signal;
  }
}

/**
 * Run one build subprocess without blocking the parent event loop. On cancellation,
 * stop the active build and wait for it to close before allowing staging cleanup.
 */
export function createBuildChildRunner({
  signalTarget = process,
  spawnChild = spawn,
  killGraceMs = 1_500,
} = {}) {
  let activeChild = null;
  let interruptedSignal = null;
  let forceKillTimer = null;

  const stopChild = (signal) => {
    if (!activeChild || activeChild.exitCode !== null || activeChild.signalCode !== null) return;
    try {
      activeChild.kill(signal);
    } catch {
      // The child may have exited between the state check and kill().
    }
    if (signal !== "SIGKILL") {
      forceKillTimer = setTimeout(() => {
        if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
          try {
            activeChild.kill("SIGKILL");
          } catch {
            // The child may have exited before the escalation timer fired.
          }
        }
      }, killGraceMs);
      forceKillTimer.unref?.();
    }
  };

  const onSigint = () => {
    if (interruptedSignal) return;
    interruptedSignal = "SIGINT";
    stopChild("SIGTERM");
  };
  const onSigterm = () => {
    if (interruptedSignal) return;
    interruptedSignal = "SIGTERM";
    stopChild("SIGTERM");
  };

  signalTarget.on("SIGINT", onSigint);
  signalTarget.on("SIGTERM", onSigterm);

  function run(command, args, options = {}) {
    if (interruptedSignal) return Promise.reject(new BuildInterruptedError(interruptedSignal));

    let child;
    try {
      child = spawnChild(command, args, options);
    } catch (error) {
      return Promise.reject(error);
    }
    activeChild = child;

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        if (activeChild === child) activeChild = null;
        if (forceKillTimer) {
          clearTimeout(forceKillTimer);
          forceKillTimer = null;
        }
        callback(value);
      };

      child.once("error", (error) => finish(reject, error));
      child.once("close", (code, signal) => {
        if (interruptedSignal) {
          finish(reject, new BuildInterruptedError(interruptedSignal));
        } else if (code === 0) {
          finish(resolve);
        } else {
          finish(reject, new Error(`Build subprocess failed with status ${code ?? "unknown"} (signal=${signal ?? "none"}).`));
        }
      });

      // A cancellation can arrive between the initial check and child startup.
      if (interruptedSignal) stopChild("SIGTERM");
    });
  }

  return {
    run,
    get interruptedSignal() {
      return interruptedSignal;
    },
    throwIfInterrupted() {
      if (interruptedSignal) throw new BuildInterruptedError(interruptedSignal);
    },
    dispose() {
      signalTarget.off("SIGINT", onSigint);
      signalTarget.off("SIGTERM", onSigterm);
      if (forceKillTimer) clearTimeout(forceKillTimer);
    },
  };
}
