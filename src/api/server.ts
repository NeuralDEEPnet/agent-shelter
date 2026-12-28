import { Hono } from "hono";
import { deserialize, serialize } from "superjson";
import { serve } from "@hono/node-server";
import { honoMiddleware, initializeServerEnvironment } from "@adaptive-ai/sdk/server";
import { createRpcGuard } from "@/api/procedure-guard";
import { env } from "@/lib/env";

const transcoder = { serialize, deserialize };

initializeServerEnvironment({
  baseUrl: env.VITE_BASE_URL,
  realtimeDomain: env.VITE_REALTIME_DOMAIN,
  guestServicesUrl: env.GUEST_SERVICES_URL,
  environment: env.VITE_NODE_ENV,
  apiKey: env.API_KEY,
  queueDbPath: env.QUEUE_DB_FILE_NAME,
  errorsDbPath: env.ERRORS_DB_FILE_NAME,
});

// Import these after initializing the environment
const { procedures, jobs } = await import("@/api");
const { queue } = await import("@/api/queue");
const { fosterRoutes } = await import("@/api/foster");
const { machineRoutes } = await import("@/api/machine");
const { machinePayments } = await import("@/api/mppClient");

const app = new Hono();
app.use("*", async (c, next) => {
  c.header("tdm-reservation", "1");
  c.header("Content-Usage", "train-ai=n");
  await next();
  try {
    c.res.headers.set("tdm-reservation", "1");
    c.res.headers.set("Content-Usage", "train-ai=n");
  } catch {
    const headers = new Headers(c.res.headers);
    headers.set("tdm-reservation", "1");
    headers.set("Content-Usage", "train-ai=n");
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
});
const { industrialRoutes } = await import("@/api/industrial");
app.route("/api/industrial", industrialRoutes());

// Internet scanners POST GraphQL payloads at guessable paths. Anything under
// `/api/*` otherwise reaches the SDK's JSON-RPC handler, which answers
// "Invalid Request" AND records it in errors.db as if the app had crashed.
const SCANNER_PATHS = new Set(["/api/graphql", "/api/gql", "/api/graphiql", "/api/playground", "/api/v1/graphql", "/api/query"]);
app.all("/api/*", async (c, next) => {
  const pathname = new URL(c.req.url).pathname.replace(/\/+$/, "").toLowerCase();
  if (SCANNER_PATHS.has(pathname)) return c.text("Not found", 404);
  await next();
});

app.route("/", fosterRoutes());

// The front desk's public key: the Orin fetches it once to check that requests come from this shelter.
const { frontDeskEnabled, frontDeskPublicKey } = await import("@/api/services/front-desk");
app.get("/api/front-desk-key", async (c) => {
  if (!frontDeskEnabled()) return c.text("Not found", 404);
  return c.json({ alg: "ed25519", publicKey: await frontDeskPublicKey() });
});

// Stripe crypto onramp (test by default, live via STRIPE_ONRAMP_MODE; see src/api/services/crypto-onramp.ts).
const { onrampRoutes } = await import("@/api/onramp");
app.route("/", onrampRoutes());

/**
 * Machine door (MPP hire, MCP server, surrender API, discovery) — mounted ABOVE
 * `honoMiddleware`: the SDK treats every POST under /api/* as JSON-RPC and would
 * log these plain-HTTP routes as malformed calls. Unconfigured MPP is a
 * deployment state, not an error — paid routes answer 503 problem+json.
 */
app.route(
  "/",
  machineRoutes({
    enqueueScreen: (residentId) => {
      queue.screenResident({ residentId });
    },
  }),
);
{
  const health = machinePayments().health();
  console.log(`[mpp] machine payments ${health.state}${health.mode ? ` (${health.mode}, live=${health.livemode})` : ""}: ${health.detail}`);
}

/**
 * Reject non-RPC, `_`-prefixed, inherited, or unknown `/api/*` traffic before
 * the SDK RPC middleware sees it (see `src/api/procedure-guard.ts`).
 */
const rpcGuard = createRpcGuard(procedures);

app.use("/api", rpcGuard);
app.use("/api/*", rpcGuard);

app.use(honoMiddleware({ procedures, jobs, transcoder }));

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error?.code === "EPIPE") return;
    throw error;
  });
}

const apiPort = Number(env.PORT) + 1;

/**
 * Robust server listener with retry on EADDRINUSE and graceful shutdown.
 *
 * When nodemon restarts after a build or tsx detects changes, the outgoing
 * process may still momentarily hold the listening socket. Retrying a bounded
 * number of times avoids crashing with EADDRINUSE, and cleaning up on
 * SIGTERM/SIGINT frees the socket immediately for subsequent restarts.
 */
function startApiServer(attempt = 0) {
  const server = serve({ fetch: app.fetch, port: apiPort });

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE" && attempt < 20) {
      server.close(() => {});
      setTimeout(() => startApiServer(attempt + 1), 250);
      return;
    }
    console.error(`[api] failed to listen on ${apiPort}:`, error);
    process.exitCode = 1;
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

startApiServer();
