import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { callerIp, createOnrampSession, handleOnrampWebhook, onrampPublicConfig, type OnrampRequest } from "@/api/services/crypto-onramp";

/**
 * Stripe crypto onramp doors (test or live, see STRIPE_ONRAMP_MODE). Mounted above the SDK's RPC
 * middleware in server.ts, like the machine door, so plain-HTTP POSTs are not
 * logged as malformed JSON-RPC.
 *
 *   GET  /api/onramp/config   public, key-free: state, limits, networks
 *   POST /api/onramp/session  mint one session → { sessionId, clientSecret, publishableKey }
 *   POST /api/onramp/webhook  Stripe `crypto.onramp_session.updated` (signed)
 */
export function onrampRoutes() {
  const app = new Hono();
  const noStore = { "cache-control": "no-store" };

  app.get("/api/onramp/config", (c) => c.json(onrampPublicConfig(), 200, { "cache-control": "no-cache" }));

  app.post("/api/onramp/session", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    let input: OnrampRequest = {};
    try {
      const parsed = await c.req.json();
      if (parsed && typeof parsed === "object") input = parsed as OnrampRequest;
    } catch {
      return c.json({ ok: false, code: "invalid", detail: "Send a JSON body." }, 400, noStore);
    }
    const out = await createOnrampSession(input, { ip: callerIp(c.req.raw.headers) });
    if (!out.ok) return c.json(out, out.status, noStore);
    // The client secret is the customer's alone: no caching, never logged.
    return c.json(out, 200, noStore);
  });

  app.post("/api/onramp/webhook", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const raw = await c.req.text();
    const out = await handleOnrampWebhook(raw, c.req.header("stripe-signature"));
    return c.json({ received: out.status === 200, outcome: out.outcome, detail: out.detail }, out.status);
  });

  return app;
}
