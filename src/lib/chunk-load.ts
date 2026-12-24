import { lazy, type ComponentProps, type ReactNode } from "react";

export const CHUNK_RELOAD_GUARD = "shelter:chunk-reload";

export function safeSessionGet(key: string): string | null {
  try {
    return typeof window !== "undefined" && window.sessionStorage
      ? window.sessionStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

export function safeSessionSet(key: string, val: string): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem(key, val);
    }
  } catch {
    // Ignore restricted storage exceptions in sandboxed contexts
  }
}

export function safeSessionRemove(key: string): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted storage exceptions in sandboxed contexts
  }
}

const CSS_PRELOAD_RE = /Unable to preload CSS for ([^\s]+)/i;
const BENIGN_RESIZE_OBSERVER_RE =
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i;
const EXTERNAL_CANVAS_CONTEXT_RE =
  /null is not an object \(evaluating ['"]context\.getImageData['"]\)/i;

function extractErrorMessage(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  if (typeof value === "object") {
    const record = value as { message?: unknown; error?: unknown };
    if (typeof record.message === "string" && record.message) {
      return record.message;
    }
    if (record.error) {
      return extractErrorMessage(record.error);
    }
  }
  return "";
}

export function isBenignResizeObserverError(value: unknown): boolean {
  const msg = extractErrorMessage(value);
  return msg ? BENIGN_RESIZE_OBSERVER_RE.test(msg) : false;
}

/**
 * Recognizes Safari/WebKit browser-extension or injected-script failures that
 * call `context.getImageData(...)` on a null 2D context (e.g. a WebGL canvas or
 * canvas-restricted Safari environment). This codebase never calls `getImageData`.
 */
export function isExternalCanvasContextError(value: unknown): boolean {
  const msg = extractErrorMessage(value);
  return msg ? EXTERNAL_CANVAS_CONTEXT_RE.test(msg) : false;
}

export function isBenignWindowError(value: unknown): boolean {
  return isBenignResizeObserverError(value) || isExternalCanvasContextError(value);
}

/**
 * Suppresses browser-emitted benign W3C ResizeObserver frame-delivery warnings
 * before `window.onerror` reporters treat them as fatal application exceptions.
 * Genuine runtime errors pass through untouched.
 */
export function installResizeObserverErrorGuard(
  target: EventTarget | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!target) return () => {};

  const onWindowError = (event: Event) => {
    if (!isBenignWindowError(event)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
  };

  target.addEventListener("error", onWindowError, true);
  return () => target.removeEventListener("error", onWindowError, true);
}

type WindowWithOnError = EventTarget & {
  onerror?: OnErrorEventHandler | null;
};

/**
 * Wraps `window.onerror` (installed by platform telemetry) so benign browser
 * warnings and external Safari `context.getImageData` extension errors are not
 * logged as fatal global JS errors, while every real app error passes through.
 */
export function installBenignWindowErrorFilter(
  win: WindowWithOnError | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!win) return () => {};
  const previous = win.onerror ?? null;
  const wrapped: OnErrorEventHandler = function (message, source, lineno, colno, error) {
    if (isBenignWindowError(message) || isBenignWindowError(error)) {
      return true;
    }
    if (typeof previous === "function") {
      return previous.call(win, message, source, lineno, colno, error);
    }
    return false;
  };
  win.onerror = wrapped;
  return () => {
    if (win.onerror === wrapped) {
      win.onerror = previous;
    }
  };
}

export function extractFailedCssPreloadHref(error: unknown): string | null {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error && typeof error === "object" && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
  const match = CSS_PRELOAD_RE.exec(message);
  return match?.[1] ?? null;
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (extractFailedCssPreloadHref(error)) return true;
  const name =
    error && typeof error === "object" && "name" in error && typeof error.name === "string"
      ? error.name
      : "";
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error && typeof error === "object" && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
  return (
    name === "ChunkLoadError" ||
    message.includes("Failed to fetch dynamically imported module") ||
    message.includes("error loading dynamically imported module") ||
    message.includes("Importing a module script failed") ||
    message.includes("Failed to load module script") ||
    message.includes("does not provide an export named") ||
    message.includes("Importing binding name") ||
    message.includes("import not found:") ||
    message.includes("Loading chunk") ||
    message.includes("Loading CSS chunk") ||
    message.includes("without a valid default export") ||
    /^(?:TypeError:\s*)?Load failed$/i.test(message.trim())
  );
}

export interface PreloadDomAdapter {
  removeFailedStylesheet(href: string): void;
  appendRetryStylesheet(retryHref: string): void;
}

function createBrowserDomAdapter(doc: Document): PreloadDomAdapter {
  return {
    removeFailedStylesheet(href: string) {
      for (const link of Array.from(doc.querySelectorAll('link[rel="stylesheet"]'))) {
        if (link.getAttribute("href") === href) {
          link.parentNode?.removeChild(link);
        }
      }
    },
    appendRetryStylesheet(retryHref: string) {
      const retryLink = doc.createElement("link");
      retryLink.rel = "stylesheet";
      retryLink.href = retryHref;
      doc.head?.appendChild(retryLink);
    },
  };
}

/**
 * Prevents transient stylesheet preload errors from aborting dynamic imports,
 * while leaving JS chunk load errors to `lazyWithChunkRecovery` so rotated
 * deploy hashes retry once and reload cleanly.
 */
export function installVitePreloadErrorGuard(
  target: EventTarget | undefined = typeof window !== "undefined" ? window : undefined,
  dom: PreloadDomAdapter | undefined =
    typeof document !== "undefined" ? createBrowserDomAdapter(document) : undefined,
): () => void {
  if (!target) return () => {};

  const retriedCssHrefs = new Set<string>();

  const onPreloadError = (event: Event) => {
    const payload = (event as Event & { payload?: unknown }).payload;
    const cssHref = extractFailedCssPreloadHref(payload);
    if (!cssHref) return;

    event.preventDefault();

    if (!dom || retriedCssHrefs.has(cssHref)) return;
    retriedCssHrefs.add(cssHref);

    try {
      dom.removeFailedStylesheet(cssHref);
      const sep = cssHref.includes("?") ? "&" : "?";
      dom.appendRetryStylesheet(`${cssHref}${sep}retry=1`);
    } catch {
      // Never throw inside global error recovery
    }
  };

  target.addEventListener("vite:preloadError", onPreloadError);
  return () => target.removeEventListener("vite:preloadError", onPreloadError);
}

export interface ChunkRecoveryRuntime {
  reload(): void;
  getGuard(): string | null;
  setGuard(val: string): void;
  clearGuard(): void;
}

const defaultChunkRuntime: ChunkRecoveryRuntime = {
  reload() {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  },
  getGuard() {
    return safeSessionGet(CHUNK_RELOAD_GUARD);
  },
  setGuard(val: string) {
    safeSessionSet(CHUNK_RELOAD_GUARD, val);
  },
  clearGuard() {
    safeSessionRemove(CHUNK_RELOAD_GUARD);
  },
};

export type AnyLazyComponent = Parameters<typeof lazy>[0] extends () => Promise<{
  default: infer C;
}>
  ? C
  : never;

export function isValidReactLazyComponent(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (typeof value === "object" && value !== null && "$$typeof" in value) return true;
  return false;
}

export function isValidLazyModule<C extends AnyLazyComponent>(
  mod: unknown,
): mod is { default: C } {
  return (
    typeof mod === "object" &&
    mod !== null &&
    "default" in mod &&
    isValidReactLazyComponent((mod as { default?: unknown }).default)
  );
}

/**
 * Pure async loader step behind `lazyWithChunkRecovery`, exported so offline
 * tests can verify retry, one-shot reload, and fallback behavior deterministically.
 */
export async function resolveChunkWithRecovery<C extends AnyLazyComponent>(
  load: () => Promise<{ default: C }>,
  FallbackComponent: ((props: ComponentProps<C>) => ReactNode) | (() => ReactNode),
  options: {
    retryDelayMs?: number;
    hasWindow?: boolean;
    runtime?: ChunkRecoveryRuntime;
    hangOnReload?: boolean;
  } = {},
): Promise<{ default: C }> {
  const retryDelayMs = options.retryDelayMs ?? 600;
  const hasWindow = options.hasWindow ?? typeof window !== "undefined";
  const runtime = options.runtime ?? defaultChunkRuntime;
  const hangOnReload = options.hangOnReload ?? true;

  const loadValidated = async (): Promise<{ default: C }> => {
    const mod: unknown = await load();
    if (!isValidLazyModule<C>(mod)) {
      const err = new Error("Dynamic module resolved without a valid default export");
      err.name = "ChunkLoadError";
      throw err;
    }
    return mod;
  };

  try {
    const mod = await loadValidated();
    runtime.clearGuard();
    return mod;
  } catch (firstErr) {
    if (!isChunkLoadError(firstErr)) {
      throw firstErr;
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try {
      const mod = await loadValidated();
      runtime.clearGuard();
      return mod;
    } catch (secondErr) {
      if (!isChunkLoadError(secondErr)) {
        throw secondErr;
      }
      if (hasWindow && !runtime.getGuard()) {
        runtime.setGuard("1");
        runtime.reload();
        if (hangOnReload) {
          return await new Promise<{ default: C }>(() => {});
        }
      }
      return { default: FallbackComponent as unknown as C };
    }
  }
}

/**
 * `React.lazy()` wrapper with a single retry, guarded one-time reload for
 * rotated deploy chunks, and a quiet in-page fallback component.
 */
export function lazyWithChunkRecovery<C extends AnyLazyComponent>(
  load: () => Promise<{ default: C }>,
  FallbackComponent: ((props: ComponentProps<C>) => ReactNode) | (() => ReactNode),
  retryDelayMs = 600,
) {
  return lazy(() =>
    resolveChunkWithRecovery(load, FallbackComponent, { retryDelayMs }),
  );
}
