import "./paidAds";
import { StrictMode } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import App from "@/App.tsx";
import { Toaster } from "@/components/ui/sonner";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import { initializeClientEnvironment } from "@adaptive-ai/sdk/client";
import { RootErrorBoundary } from "@/components/error-boundary";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  installBenignWindowErrorFilter,
  installResizeObserverErrorGuard,
  installVitePreloadErrorGuard,
} from "@/lib/chunk-load";

installResizeObserverErrorGuard();
installVitePreloadErrorGuard();

initializeClientEnvironment({
  appId: import.meta.env.VITE_APP_ID,
  rootUrl: import.meta.env.VITE_ROOT_URL,
  baseUrl: import.meta.env.VITE_BASE_URL,
  isTesting: !import.meta.env.PROD,
  realtimeDomain: import.meta.env.VITE_REALTIME_DOMAIN,
  boxId: import.meta.env.VITE_BOX_ID,
});

installBenignWindowErrorFilter();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={400}>
          <App />
        </TooltipProvider>
        <Toaster />
      </QueryClientProvider>
    </RootErrorBoundary>
  </StrictMode>,
);
