/**
 * Silent, single-context WebGL2 acquisition for Three.js r186+ views.
 *
 * Calling `new THREE.WebGLRenderer()` without a pre-acquired `context` attaches
 * a `webglcontextcreationerror` listener inside Three.js and logs multiple
 * `console.error` lines whenever WebGL2 is disabled or sandboxed. Acquiring the
 * `webgl2` context ourselves first (and caching permanent failure) creates at
 * most one context when supported and falls back quietly to 2D/SVG with zero
 * console errors when unavailable.
 */

let webgl2KnownUnavailable = false;

export function hasWebGL2Support(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof WebGL2RenderingContext !== "undefined"
  );
}

export function isWebGL2KnownUnavailable(): boolean {
  return webgl2KnownUnavailable;
}

export function canAttemptWebGL2(): boolean {
  return hasWebGL2Support() && !webgl2KnownUnavailable;
}

export function markWebGL2Unavailable(): void {
  webgl2KnownUnavailable = true;
}

export function resetWebGL2ProbeForTest(): void {
  webgl2KnownUnavailable = false;
}

export function acquireWebGL2Context(
  canvas: HTMLCanvasElement,
  attributes?: WebGLContextAttributes,
): WebGL2RenderingContext | null {
  if (!canAttemptWebGL2()) return null;

  const tryGet = (
    attrs?: WebGLContextAttributes,
  ): WebGL2RenderingContext | null => {
    try {
      const ctx = attrs
        ? canvas.getContext("webgl2", attrs)
        : canvas.getContext("webgl2");
      if (!ctx) return null;
      if (typeof ctx.isContextLost === "function" && ctx.isContextLost()) {
        return null;
      }
      return ctx;
    } catch {
      return null;
    }
  };

  let gl = tryGet(attributes);
  if (!gl && attributes?.powerPreference) {
    const relaxed: WebGLContextAttributes = { ...attributes };
    delete relaxed.powerPreference;
    gl = tryGet(relaxed);
  }
  if (!gl) {
    webgl2KnownUnavailable = true;
    return null;
  }
  return gl;
}

/**
 * Releases canvas backing-store memory promptly on unmount (important on iOS /
 * Safari WebKit where total active canvas memory is tightly capped).
 */
export function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore detached or restricted canvas teardown errors
  }
}
