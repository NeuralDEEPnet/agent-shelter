import { test } from "node:test";
import assert from "node:assert/strict";
import {
  installBenignWindowErrorFilter,
  isChunkLoadError,
  isExternalCanvasContextError,
  isValidLazyModule,
  resolveChunkWithRecovery,
} from "../src/lib/chunk-load";
import { euro, euroWhole } from "../src/lib/format";
import {
  acquireWebGL2Context,
  canAttemptWebGL2,
  isWebGL2KnownUnavailable,
  releaseCanvasMemory,
  resetWebGL2ProbeForTest,
} from "../src/lib/webgl";

test("isChunkLoadError recognizes stale deploy ESM export-mismatch SyntaxErrors across browsers", () => {
  assert.equal(
    isChunkLoadError(
      new SyntaxError(
        "The requested module './checkout-tab-Bq3bPh8K.js' does not provide an export named 'g'",
      ),
    ),
    true,
  );
  assert.equal(
    isChunkLoadError(new SyntaxError("Importing binding name 'g' is not found.")),
    true,
  );
  assert.equal(
    isChunkLoadError(new SyntaxError("import not found: default")),
    true,
  );
  assert.equal(
    isChunkLoadError(new TypeError("Failed to load module script")),
    true,
  );
  // Genuine unrelated SyntaxError or TypeError must NOT be treated as a chunk load error
  assert.equal(
    isChunkLoadError(new SyntaxError("Unexpected token '}'")),
    false,
  );
  assert.equal(
    isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'toFixed')")),
    false,
  );
});

test("resolveChunkWithRecovery triggers one guarded reload for stale export-mismatch SyntaxErrors", async () => {
  let guard: string | null = null;
  let reloads = 0;
  const runtime = {
    reload: () => {
      reloads += 1;
    },
    getGuard: () => guard,
    setGuard: (v: string) => {
      guard = v;
    },
    clearGuard: () => {
      guard = null;
    },
  };
  const Fallback = () => null;
  const res = await resolveChunkWithRecovery(
    async () => {
      throw new SyntaxError(
        "The requested module './checkout-tab-Bq3bPh8K.js' does not provide an export named 'g'",
      );
    },
    Fallback,
    { retryDelayMs: 1, hasWindow: true, runtime, hangOnReload: false },
  );
  assert.equal(reloads, 1);
  assert.equal(guard, "1");
  assert.equal(res.default, Fallback);
});

test("acquireWebGL2Context fails quietly, caches unavailability, and retries without powerPreference", () => {
  const prevDoc = globalThis.document;
  const prevGl2 = (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext;
  try {
    (globalThis as { document?: unknown }).document = {};
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext =
      function FakeWebGL2() {};
    resetWebGL2ProbeForTest();
    assert.equal(canAttemptWebGL2(), true);

    // 1) Returns null and caches unavailability when getContext returns null
    let calls = 0;
    const deadCanvas = {
      getContext: () => {
        calls += 1;
        return null;
      },
    } as unknown as HTMLCanvasElement;

    assert.equal(
      acquireWebGL2Context(deadCanvas, {
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      }),
      null,
    );
    assert.equal(calls, 2, "tries requested attrs then relaxed attrs once");
    assert.equal(isWebGL2KnownUnavailable(), true);
    assert.equal(canAttemptWebGL2(), false);

    // Subsequent call short-circuits without touching getContext again
    assert.equal(acquireWebGL2Context(deadCanvas), null);
    assert.equal(calls, 2);

    // 2) Retries without powerPreference when relaxed attributes succeed
    resetWebGL2ProbeForTest();
    const fakeCtx = { isContextLost: () => false } as unknown as WebGL2RenderingContext;
    const relaxedCanvas = {
      getContext: (_id: string, attrs?: WebGLContextAttributes) =>
        attrs?.powerPreference ? null : fakeCtx,
    } as unknown as HTMLCanvasElement;
    assert.equal(
      acquireWebGL2Context(relaxedCanvas, {
        antialias: true,
        powerPreference: "high-performance",
      }),
      fakeCtx,
    );
    assert.equal(isWebGL2KnownUnavailable(), false);

    // 3) Rejects an already-lost context
    resetWebGL2ProbeForTest();
    const lostCanvas = {
      getContext: () => ({ isContextLost: () => true }),
    } as unknown as HTMLCanvasElement;
    assert.equal(acquireWebGL2Context(lostCanvas), null);
    assert.equal(isWebGL2KnownUnavailable(), true);
  } finally {
    resetWebGL2ProbeForTest();
    (globalThis as { document?: unknown }).document = prevDoc;
    (globalThis as { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext = prevGl2;
  }
});

test("euro formatting handles undefined and non-finite inputs safely", () => {
  assert.equal(euro(125), "€1.25");
  assert.equal(euro(undefined as unknown as number), "€0.00");
  assert.equal(euro(Number.NaN), "€0.00");
  assert.equal(euroWhole(100), "€1");
  assert.equal(euroWhole(undefined as unknown as number), "€0");
});

test("resolveChunkWithRecovery never returns an undefined default export (prevents React #306)", async () => {
  assert.equal(isValidLazyModule(undefined), false);
  assert.equal(isValidLazyModule({}), false);
  assert.equal(isValidLazyModule({ default: undefined }), false);
  assert.equal(isValidLazyModule({ default: () => null }), true);
  assert.equal(isChunkLoadError(new TypeError("Load failed")), true);

  let guard: string | null = null;
  let reloads = 0;
  let attempts = 0;
  const runtime = {
    reload: () => {
      reloads += 1;
    },
    getGuard: () => guard,
    setGuard: (v: string) => {
      guard = v;
    },
    clearGuard: () => {
      guard = null;
    },
  };
  const Fallback = () => null;

  // Simulate Vite/Safari resolving to undefined or { default: undefined }
  const res = await resolveChunkWithRecovery(
    async () => {
      attempts += 1;
      return (attempts === 1 ? undefined : { default: undefined }) as unknown as { default: () => null };
    },
    Fallback,
    { retryDelayMs: 1, hasWindow: true, runtime, hangOnReload: false },
  );
  assert.equal(attempts, 2, "retries once when dynamic import resolves without a valid component");
  assert.equal(reloads, 1, "triggers one guarded reload");
  assert.equal(res.default, Fallback, "falls back cleanly instead of passing undefined to React.lazy");
});

test("installBenignWindowErrorFilter suppresses Safari external context.getImageData errors but forwards real errors", () => {
  assert.equal(
    isExternalCanvasContextError("TypeError: null is not an object (evaluating 'context.getImageData')"),
    true,
  );
  assert.equal(
    isExternalCanvasContextError("TypeError: null is not an object (evaluating 'foo.bar')"),
    false,
  );

  const seen: string[] = [];
  const fakeWin = Object.assign(new EventTarget(), {
    onerror: ((msg: unknown) => {
      seen.push(String(msg));
      return false;
    }) as OnErrorEventHandler,
  });

  const dispose = installBenignWindowErrorFilter(fakeWin);
  assert.equal(
    fakeWin.onerror?.("TypeError: null is not an object (evaluating 'context.getImageData')"),
    true,
  );
  assert.equal(
    fakeWin.onerror?.("ResizeObserver loop completed with undelivered notifications."),
    true,
  );
  assert.deepEqual(seen, []);

  assert.equal(fakeWin.onerror?.("TypeError: real app bug"), false);
  assert.deepEqual(seen, ["TypeError: real app bug"]);
  dispose();
});

test("releaseCanvasMemory resets canvas dimensions to free WebKit backing memory", () => {
  const fakeCanvas = { width: 640, height: 360 } as HTMLCanvasElement;
  releaseCanvasMemory(fakeCanvas);
  assert.equal(fakeCanvas.width, 0);
  assert.equal(fakeCanvas.height, 0);
  releaseCanvasMemory(null);
});
