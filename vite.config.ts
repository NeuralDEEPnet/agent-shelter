import { createLogger, defineConfig, HttpProxy, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import http from "http";
import { resolve } from "node:path";
import { shelterPrerender } from "./vite.prerender-plugin";

function proxyConfig(proxy: HttpProxy.ProxyServer) {
  proxy.on("error", function (err, _req, res) {
    if ("writeHead" in res) {
      (res as http.ServerResponse).writeHead(500, {
        "Content-Type": "application/json",
      });

      res.end(
        JSON.stringify({
          json: { error: "PROXY_ERROR", details: err.message },
        }),
      );
    }
  });
}

const pad = (n: number) => String(n).padStart(2, "0");
const pad3 = (n: number) => String(n).padStart(3, "0");

function formatTimestamp(d: Date) {
  return (
    `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${pad3(d.getMilliseconds())}`
  );
}

function timestampedLogger() {
  const base = createLogger("info", { allowClearScreen: false });
  const withTimestamp = (
    log: (msg: string, opts?: { timestamp?: boolean }) => void,
  ) => {
    return (msg: string, opts?: { timestamp?: boolean }) =>
      log(`[${formatTimestamp(new Date())}] ${msg}`, {
        ...opts,
        timestamp: false,
      });
  };

  return {
    ...base,
    info: withTimestamp(base.info.bind(base)),
    warn: withTimestamp(base.warn.bind(base)),
    warnOnce: withTimestamp(base.warnOnce.bind(base)),
    error: withTimestamp(base.error.bind(base)),
  };
}

function rightsReservationHeadersPlugin(): import("vite").Plugin {
  const applyHeaders = (
    _req: import("http").IncomingMessage,
    res: import("http").ServerResponse,
    next: () => void,
  ) => {
    res.setHeader("tdm-reservation", "1");
    res.setHeader("Content-Usage", "train-ai=n");
    next();
  };
  return {
    name: "shelter:rights-reservation-headers",
    configureServer(server) {
      server.middlewares.use(applyHeaders);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyHeaders);
    },
  };
}

export default ({ mode }: { mode: "development" | "production" }) => {
  console.log(`Started vite server in mode: ${mode}`);
  // Vite evaluates its config before loading `import.meta.env`. Do not import
  // the runtime validator here: it requires server-only credentials/database
  // settings that are intentionally absent from client build workers.
  const configEnv = loadEnv(mode, process.cwd(), "PORT");
  const port = Number(configEnv.PORT || process.env.PORT || 3000);

  return defineConfig({
    // shelterPrerender: server-rendered fragments for non-JS fetchers (see vite.prerender-plugin.ts).
    plugins: [rightsReservationHeadersPlugin(), tsconfigPaths(), react(), tailwindcss(), shelterPrerender({ apiPort: port + 1 })],
    customLogger: timestampedLogger(),
    server: {
      port,
      strictPort: true,
      allowedHosts: true,
      watch: {
        ignored: [
          "**/*.db",
          "**/*.db-journal",
          "**/*.db-shm",
          "**/*.db-wal",
          "**/*.log",
          resolve(import.meta.dirname, "data/**"),
          resolve(import.meta.dirname, "migrations/**"),
        ],
      },
      proxy: {
        "/_logger": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
        "/api/": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
        "^/mcp(/|\\?|$)": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
      },
    },
    preview: {
      port,
      strictPort: true,
      allowedHosts: true,
      proxy: {
        "/_logger": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
        "/api/": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
        "^/mcp(/|\\?|$)": {
          target: "http://localhost:" + (port + 1),
          changeOrigin: true,
          secure: false,
          configure: proxyConfig,
        },
      },
    },
  });
};
