import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isChunkLoadError,
  resolveChunkWithRecovery,
} from "../src/lib/chunk-load";
import { euro, euroWhole } from "../src/lib/format";
import {
  acquireWebGL2Context,
  canAttemptWebGL2,
  isWebGL2KnownUnavailable,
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
