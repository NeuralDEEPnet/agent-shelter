import React, { type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  CHUNK_RELOAD_GUARD,
  isChunkLoadError,
  safeSessionGet,
  safeSessionRemove,
  safeSessionSet,
} from "@/lib/chunk-load";

type RootErrorBoundaryProps = {
  children: ReactNode;
};

type RootErrorBoundaryState = {
  hasError: boolean;
  error: Error | null;
};

export class RootErrorBoundary extends React.Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  state: RootErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: Error): RootErrorBoundaryState {
    return { hasError: true, error };
  }

  private get isInsideIframe(): boolean {
    return typeof window !== "undefined" && window.self !== window.top;
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    if (isChunkLoadError(error) && !safeSessionGet(CHUNK_RELOAD_GUARD)) {
      safeSessionSet(CHUNK_RELOAD_GUARD, "1");
      window.location.reload();
      return;
    }
    console.error(
      "Fatal: Root error boundary caught an error:",
      error,
      errorInfo,
    );
  }

  handleRefresh = () => {
    safeSessionRemove(CHUNK_RELOAD_GUARD);
    window.location.reload();
  };

  handleTryAgain = () => {
    this.setState({ hasError: false, error: null });
  };

  handleFixErrors = () => {
    window.parent.postMessage("fixErrors", "*");
  };

  render() {
    if (this.state.hasError) {
      const chunkError = isChunkLoadError(this.state.error);
      return (
        <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
          <div className="mx-4 max-w-md rounded-lg border border-border bg-card p-6 shadow-sm">
            <h1 className="text-lg font-semibold text-destructive">
              {chunkError ? "Shelter update ready" : "Oops!"}
            </h1>
            <p className="mt-2 text-foreground">
              {chunkError
                ? "A newer build of the shelter was published. Refresh once to load the latest version."
                : "An unexpected error occurred while rendering the app"}
            </p>

            {!chunkError && this.state.error && (
              <p className="mt-2 truncate text-sm text-muted-foreground">
                {this.state.error.message}
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              {this.isInsideIframe && !chunkError ? (
                <Button
                  type="button"
                  onClick={this.handleFixErrors}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  Fix the errors
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={this.handleRefresh}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  Refresh page
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={this.handleTryAgain}
                className="border-border bg-secondary text-secondary-foreground hover:bg-secondary/80"
              >
                Try again
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

type SilentFallbackBoundaryProps = {
  fallback: ReactNode;
  onError?: () => void;
  children: ReactNode;
};

type SilentFallbackBoundaryState = {
  failed: boolean;
};

/**
 * Isolates non-critical decorative widgets (such as 3D WebGL hero viewports) so
 * any lazy-load or runtime failure falls back quietly to their 2D/SVG artwork
 * instead of escalating to the page-wide root error boundary.
 */
export class SilentFallbackBoundary extends React.Component<
  SilentFallbackBoundaryProps,
  SilentFallbackBoundaryState
> {
  state: SilentFallbackBoundaryState = { failed: false };

  static getDerivedStateFromError(): SilentFallbackBoundaryState {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    if (this.state.failed) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}
